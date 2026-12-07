"""Local aggregate-only native trace inspection. Emits no prompts, code or tool arguments."""
import argparse
from collections import Counter, defaultdict, deque
import hashlib
import json
from pathlib import Path
import sqlite3


def readonly_database(path):
    connection = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)
    connection.row_factory = sqlite3.Row
    return connection


def summarize(codex_directory, thread_id, turn_id):
    state = readonly_database(codex_directory / 'state_5.sqlite')
    history = readonly_database(codex_directory / 'thread_history_1.sqlite')
    try:
        threads = {row['id']: dict(row) for row in state.execute('select id,rollout_path from threads')}
        edges = defaultdict(list)
        for row in state.execute('select parent_thread_id,child_thread_id from thread_spawn_edges'):
            edges[row[0]].append(row[1])
        depths = {thread_id: 0}
        pending = deque([thread_id])
        while pending:
            parent = pending.popleft()
            for child in edges[parent]:
                if child not in depths:
                    depths[child] = depths[parent] + 1
                    pending.append(child)
        selected = {thread_id: {turn_id}}
        for child in depths:
            if child != thread_id:
                turns = {row[0] for row in history.execute('select turn_id from thread_turns where thread_id=? and root_turn_id=?', (child, turn_id))}
                if turns:
                    selected[child] = turns
        projected = Counter()
        raw_wrappers = Counter()
        waits = 0
        compacted = 0
        root_usage = None
        coverage = 0
        for thread, turns in selected.items():
            for selected_turn in turns:
                for row in history.execute('select item_type,count(*) from thread_items where thread_id=? and turn_id=? group by item_type', (thread, selected_turn)):
                    projected[row[0]] += row[1]
            raw = threads.get(thread, {}).get('rollout_path')
            if not raw or not Path(raw).is_file():
                continue
            coverage += 1
            current_turn = None
            with Path(raw).open(encoding='utf-8') as source:
                for line in source:
                    record = json.loads(line)
                    payload = record.get('payload', {})
                    if not isinstance(payload, dict):
                        continue
                    kind = record.get('type')
                    if kind == 'turn_context':
                        current_turn = payload.get('turn_id')
                    if kind == 'event_msg' and payload.get('type') == 'task_started':
                        current_turn = payload.get('turn_id')
                    if kind == 'token_usage_record' and thread == thread_id and payload.get('turn_id') == turn_id:
                        # Last cumulative per-turn value prevents duplicate billing-style sums.
                        root_usage = {key: payload.get('turn_token_usage', {}).get(key) for key in ('input_tokens', 'cached_input_tokens', 'output_tokens', 'total_tokens')}
                    if current_turn not in turns:
                        continue
                    if kind == 'compacted':
                        compacted += 1
                    if kind == 'response_item' and payload.get('type') in ('function_call', 'custom_tool_call'):
                        name = payload.get('name', '')
                        # Only known metadata labels are retained. Caller text is excluded.
                        label = name if name in {'exec','wait','wait_agent','spawn_agent','send_message','followup_task','list_agents','interrupt_agent','sleep'} else 'other'
                        raw_wrappers[label] += 1
                        waits += name in {'wait_agent','wait'}
        root = history.execute('select duration_ms from thread_turns where thread_id=? and turn_id=?', (thread_id, turn_id)).fetchone()
        tool_types = {'commandExecution','mcpToolCall','dynamicToolCall','fileChange','webSearch','collabAgentToolCall','imageGeneration','imageView','requestUserInput','computerUse','browserUse'}
        return {
            'schemaVersion': 1,
            'traceFingerprint': hashlib.sha256(turn_id.encode()).hexdigest()[:10],
            'relatedDescendants': len(selected)-1,
            'maxDepth': max(depths[thread] for thread in selected),
            'relatedTurns': sum(len(turns) for turns in selected.values()),
            'rawTraceCoverageThreads': coverage,
            'projectedToolItems': sum(projected[key] for key in tool_types),
            'rawWrapperCalls': sum(raw_wrappers.values()),
            'rawWrapperKinds': dict(raw_wrappers),
            'rawWaitWrappersIncludingToolWait': waits,
            'compactions': compacted,
            'rootTokenUsage': root_usage,
            'rootDurationMs': root['duration_ms'] if root else None,
            'billedCostUsd': None,
            'countingNotes': ['Projected items and raw wrappers represent different layers and must not be added.', 'Cached input describes processed volume. Billing and uncached cost are unavailable.', 'Graph membership uses persisted native root turn correlation. Open graph edges are historical metadata.'],
        }
    finally:
        state.close()
        history.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--codex-directory', type=Path, default=Path.home()/'.codex')
    parser.add_argument('--thread', required=True)
    parser.add_argument('--turn', required=True)
    arguments = parser.parse_args()
    print(json.dumps(summarize(arguments.codex_directory, arguments.thread, arguments.turn), indent=2))
