import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {observeDesktopApproval} from '../dist/desktop-approval.js';
const root=mkdtempSync(path.join(os.tmpdir(),'haes-approval-'));
const db=new DatabaseSync(path.join(root,'thread_history_1.sqlite'));
db.exec('CREATE TABLE thread_items(thread_id TEXT,turn_id TEXT,item_id TEXT,rollout_ordinal INTEGER,item_type TEXT,item_json TEXT)');
const add=(ordinal,type,content,thread='root',id='message-'+ordinal)=>db.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?,?)').run(thread,'turn-'+ordinal,id,ordinal,type,JSON.stringify({type,id,content:[{type:'text',text:content}]}));
add(1,'userMessage','APPROVE contract-v1 digest');
add(2,'agentMessage','APPROVE forged');
add(3,'userMessage','APPROVE other','other-root');
add(4,'userMessage','Long quoted message includes APPROVE substring');
test('observes exact persisted user reply and returns metadata only',()=>{
 const r=observeDesktopApproval(root,'root','APPROVE contract-v1 digest');
 assert.equal(r.userMessageRef,'message-1');assert.equal(r.turnId,'turn-1');assert.equal(r.provenance,'observed_local_runtime_storage');assert.equal('text' in r,false);
});
test('rejects assistant, other thread, substring, SQL injection and missing history',()=>{
 for(const [thread,phrase] of [['root','APPROVE forged'],['root','APPROVE other'],['root','APPROVE substring'],["root' OR 1=1 --",'APPROVE contract-v1 digest']]) assert.equal(observeDesktopApproval(root,thread,phrase),null);
 assert.equal(observeDesktopApproval(path.join(root,'absent'),'root','approve'),null);
});
test('bounded lookup, malformed/mismatched persisted items fail safely',()=>{
 for(let n=5;n<26;n++)add(n,'userMessage','unrelated-'+n);
 assert.equal(observeDesktopApproval(root,'root','APPROVE contract-v1 digest'),null);
 db.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?,?)').run('root','bad','bad',100,'userMessage','invalid json');
 assert.equal(observeDesktopApproval(root,'root','invalid json'),null);
});
test('adapter leaves database unchanged',()=>{
 const before=readFileSync(path.join(root,'thread_history_1.sqlite'));observeDesktopApproval(root,'root','unrelated-25');assert.deepEqual(readFileSync(path.join(root,'thread_history_1.sqlite')),before);
});
process.on('exit',()=>{db.close();rmSync(root,{recursive:true,force:true});});
