import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export function observedNativeThread(home:string, threadId:string) {
  const file=join(home,'state_5.sqlite');
  if(!uuid.test(threadId) || !existsSync(file))return;
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    return db.prepare('SELECT model, reasoning_effort, agent_path FROM threads WHERE id = ?').get(threadId) as
      { model:string|null,reasoning_effort:string|null,agent_path:string|null } | undefined;
  } finally {db.close();}
}

/** A completed V1 closeAgent receipt records a successful close and the previous agent status. */
export function observeNativeClose(home:string, observerThreadId:string, target:string) {
  if(!uuid.test(observerThreadId) || !uuid.test(target))return;
  const file=join(home,'thread_history_1.sqlite');
  if(!existsSync(file))return;
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    const rows=db.prepare(`
      SELECT item_id, item_json FROM thread_items
      WHERE thread_id = ? AND item_type = 'collabAgentToolCall'
        AND json_valid(item_json) AND json_extract(item_json,'$.tool') = 'closeAgent'
      ORDER BY rollout_ordinal DESC LIMIT 250
    `).all(observerThreadId);
    for(const row of rows) {
      if(typeof row.item_json!=='string' || typeof row.item_id!=='string')continue;
      const item=JSON.parse(row.item_json);
      const previous=item.agentsStates?.[target]?.status;
      if(item.type==='collabAgentToolCall' && item.id===row.item_id && item.senderThreadId===observerThreadId && item.status==='completed'
         && Array.isArray(item.receiverThreadIds) && item.receiverThreadIds.includes(target)
         && ['pendingInit','running','completed','errored','interrupted','shutdown'].includes(previous))return `native-close:${row.item_id}`;
    }
  } finally {db.close();}
}
