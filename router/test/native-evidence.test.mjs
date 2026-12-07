import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { observeNativeClose, observedNativeThread } from '../dist/native-evidence.js';

test('local evidence differentiates a completed turn, failed close, and exact successful close',async t=>{
  const home=await mkdtemp(join(tmpdir(),'haes-native-receipt-'));
  const observer='01a24be8-a064-7000-8000-000000000001';
  const target='01a24be8-a064-7000-8000-000000000002';
  const other='01a24be8-a064-7000-8000-000000000003';
  const db=new DatabaseSync(join(home,'thread_history_1.sqlite'));
  t.after(async()=>{db.close();await rm(home,{recursive:true,force:true});});
  db.exec('CREATE TABLE thread_items(thread_id,item_id,item_type,item_json,rollout_ordinal)');
  const insert=db.prepare('INSERT INTO thread_items VALUES (?,?,?,?,?)');
  const item=(tool,status,id)=>({id,type:'collabAgentToolCall',tool,status,senderThreadId:observer,
    receiverThreadIds:[target],agentsStates:{[target]:{status:'completed'}}});
  insert.run(observer,'wait','collabAgentToolCall',JSON.stringify(item('wait','completed','wait')),1);
  insert.run(observer,'failed','collabAgentToolCall',JSON.stringify(item('closeAgent','failed','failed')),2);
  assert.equal(observeNativeClose(home,observer,target),undefined);
  insert.run(observer,'closed','collabAgentToolCall',JSON.stringify(item('closeAgent','completed','closed')),3);
  assert.equal(observeNativeClose(home,observer,other),undefined);
  assert.equal(observeNativeClose(home,observer,target),'native-close:closed');
  const metadata=new DatabaseSync(join(home,'state_5.sqlite'));
  metadata.exec('CREATE TABLE threads(id, model, reasoning_effort, agent_path)');
  metadata.prepare('INSERT INTO threads VALUES (?,?,?,?)').run(target,'gpt-6.2-sol','xhigh','/root/test');
  metadata.close();
  assert.deepEqual({...observedNativeThread(home,target)},{model:'gpt-6.2-sol',reasoning_effort:'xhigh',agent_path:'/root/test'});
});
