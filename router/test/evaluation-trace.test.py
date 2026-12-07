import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('haes_trace', Path(__file__).parent.parent / 'scripts/eval/summarize-trace.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class TraceSummaryTests(unittest.TestCase):
    def test_related_turn_filter_cumulative_tokens_and_private_text_exclusion(self):
        with tempfile.TemporaryDirectory(prefix='haes-trace-test-') as temporary:
            directory = Path(temporary)
            root = directory / 'root.jsonl'
            child = directory / 'child.jsonl'
            root_records = [
                {'type':'turn_context','payload':{'turn_id':'wanted'}},
                {'type':'response_item','payload':{'type':'function_call','name':'wait_agent','arguments':'private-synthetic-sentinel'}},
                {'type':'token_usage_record','payload':{'turn_id':'wanted','turn_token_usage':{'total_tokens':10}}},
                {'type':'token_usage_record','payload':{'turn_id':'wanted','turn_token_usage':{'total_tokens':20}}},
                {'type':'turn_context','payload':{'turn_id':'unrelated'}},
                {'type':'response_item','payload':{'type':'function_call','name':'wait_agent'}},
            ]
            child_records = [
                {'type':'turn_context','payload':{'turn_id':'child-turn'}},
                {'type':'response_item','payload':{'type':'custom_tool_call','name':'exec','input':'private-synthetic-sentinel'}},
                {'type':'compacted','payload':{}},
            ]
            root.write_text('\n'.join(json.dumps(row) for row in root_records),encoding='utf-8')
            child.write_text('\n'.join(json.dumps(row) for row in child_records),encoding='utf-8')
            state = sqlite3.connect(directory/'state_5.sqlite')
            state.executescript('create table threads(id text,rollout_path text); create table thread_spawn_edges(parent_thread_id text,child_thread_id text);')
            state.executemany('insert into threads values(?,?)',[('root',str(root)),('child',str(child))])
            state.execute('insert into thread_spawn_edges values(?,?)',('root','child'))
            state.commit()
            state.close()
            history = sqlite3.connect(directory/'thread_history_1.sqlite')
            history.executescript('create table thread_turns(thread_id text,turn_id text,root_turn_id text,duration_ms int); create table thread_items(thread_id text,turn_id text,item_type text);')
            history.executemany('insert into thread_turns values(?,?,?,?)',[('root','wanted','wanted',123),('child','child-turn','wanted',20)])
            history.executemany('insert into thread_items values(?,?,?)',[('root','wanted','commandExecution'),('child','child-turn','mcpToolCall'),('root','unrelated','commandExecution')])
            history.commit()
            history.close()
            result = module.summarize(directory,'root','wanted')
            self.assertEqual(result['relatedDescendants'],1)
            self.assertEqual(result['projectedToolItems'],2)
            self.assertEqual(result['rawWrapperCalls'],2)
            self.assertEqual(result['rawWaitWrappersIncludingToolWait'],1)
            self.assertEqual(result['compactions'],1)
            self.assertEqual(result['rootTokenUsage']['total_tokens'],20)
            self.assertIsNone(result['rootTokenUsage']['cached_input_tokens'])
            self.assertIsNone(result['billedCostUsd'])
            self.assertNotIn('private-synthetic-sentinel',json.dumps(result))


if __name__ == '__main__':
    unittest.main()
