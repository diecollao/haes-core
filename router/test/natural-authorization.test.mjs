import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {RouterEngine} from '../dist/engine.js';
import {catalog, contract, deliver, evaluator, execution, review} from './fixtures.mjs';

const thread = '01a2275a-c000-7000-8000-000000000001';
const otherThread = '01a2275a-c000-7000-8000-000000000002';
const hasCode = code => error => error.code === code;
const call = (engine, name, args = {}) => engine.call(name, {taskId:'task', ...args});
const baseScope = {
  objective:'Add JSON output to report command',
  scope:{in:['JSON output in report command'],out:['Deployment']},
  requiredReviews:[],
};

async function setup(t) {
  const home = await mkdtemp(join(tmpdir(), 'haes-natural-'));
  t.after(() => rm(home, {recursive:true,force:true}));
  const worktree = join(home, 'repo');
  await mkdir(worktree);
  const git = (...args) => execFileSync('git', ['-C',worktree,...args], {encoding:'utf8'}).trim();
  git('init','-q');
  const file = join(worktree,'report.js');
  await writeFile(file,'export const report = "text";\n');
  git('add','report.js');
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture');
  const state = join(home, 'data');
  const engine = new RouterEngine(state, catalog, {liveEnabled:false,billingApproved:false}, fetch, {requireHaes:true,codexHome:home});
  const makeContract = changes => contract({...baseScope,haes:{worktree,baseRevision:git('rev-parse','HEAD')},...changes});
  async function makeTask(changes, taskId='task', previousTaskId) {
    const created = await engine.call('create_task',{taskId,contract:makeContract(changes),...(previousTaskId ? {previousTaskId} : {})});
    await engine.call('register_evaluator',{taskId,evaluator:{...evaluator,sessionId:thread,nativeAgentRef:thread}});
    return created;
  }
  return {home,worktree,file,state,engine,makeTask};
}

function desktop(home) {
  const path=join(home,'thread_history_1.sqlite');
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE thread_items(thread_id TEXT,turn_id TEXT,item_id TEXT,rollout_ordinal INTEGER,item_type TEXT,created_at_ms INTEGER,item_json TEXT)');
  db.close();
  let ordinal = 0;
  let users = 0;
  return {
    append(text, {type='userMessage', nativeThread=thread, at=Date.now(), content, jsonType=type, turnId, phase='final_answer', channel} = {}) {
      ++ordinal;
      if(type==='userMessage') ++users;
      const messageId = `message-${ordinal}`;
      const turn = turnId ?? `turn-${ordinal}`;
      const item = type==='userMessage' ? {content:content??[{type:'text',text}]} : {text,phase,channel};
      const writer=new DatabaseSync(path);
      try {
        writer.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?,?,?)').run(nativeThread,turn,messageId,ordinal,type,at,
          JSON.stringify({type:jsonType,id:messageId,...item}));
      } finally {writer.close();}
      return {source:'desktop_thread_history',threadId:nativeThread,turnId:turn,messageId};
    },
    userCount:()=>users,
  };
}

async function authorization(engine, kind='request', taskId='task') {
  const context = await engine.call('inspect_scope_authorization',{taskId});
  return {taskId,contractHash:context.contractHash,contractVersion:context.contractVersion,kind,userMessageRef:context.userMessageRef};
}

async function technicalDelivery(f) {
  const e = f.engine;
  const route = await call(e,'recommend_execution');
  const lead = execution({...route.task.recommendation.recommended,nativeAgentRef:otherThread});
  await call(e,'reserve_capacity',{agentId:lead.agentId,reservationId:'lead'});
  await call(e,'mark_spawn_attempt',{reservationId:'lead'});
  await call(e,'bind_reservation',{reservationId:'lead',observation:{
    status:'running',nativeRef:otherThread,source:'caller_report',at:new Date().toISOString(),evidenceRef:'fixture:native',
  }});
  await call(e,'register_execution',{execution:lead});
  await writeFile(f.file,'export const report = "{}";\n');
  const {candidate} = await call(e,'inspect_candidate');
  const documentationGate={outcome:'NOT_REQUIRED',justification:'Synthetic fixture.',changedPaths:[],evidenceRefs:['fixture:docs']};
  const d = await deliver(e,{candidateDigest:candidate.candidateDigest,files:candidate.changedFiles,documentationGate,
    tests:[{id:'unit',result:'passed',exitCode:0,evidenceRef:'fixture:test',candidateDigest:candidate.candidateDigest}]});
  const outcome = await call(e,'record_review',{review:review(d,{reviewerAgentId:evaluator.agentId,reviewerSessionId:thread,checks:[],documentationGate})});
  assert.equal(outcome.state,'TECHNICALLY_ACCEPTED');
  assert.equal(outcome.task.humanDecision,undefined);
  return {d,lead,approval:outcome.task.approval};
}

test('existing direct native request authorizes and reaches technical acceptance with zero extra human turns',async t=>{
  const f=await setup(t);
  const chat=desktop(f.home);
  const original=chat.append('Add JSON output to the report command. PRIVATE_FIXTURE_DIALOGUE');
  await f.makeTask();
  const proof=await authorization(f.engine);
  assert.deepEqual(proof.userMessageRef,original);
  const approved=await call(f.engine,'authorize_scope',proof);
  assert.equal(approved.state,'APPROVED_FOR_IMPLEMENTATION');
  assert.equal(approved.task.approval.kind,'request');
  assert.deepEqual(approved.task.approval.observed,original);
  assert.equal('phrase' in approved.task.approval,false);
  await technicalDelivery(f);
  assert.equal(chat.userCount()-1,0);
  assert.doesNotMatch(await readFile(join(f.state,'state.json'),'utf8'),/PRIVATE_FIXTURE_DIALOGUE/);
});

test('legacy implementation and explicit human review use two extra user turns in the same fixture',async t=>{
  const f=await setup(t);
  const chat=desktop(f.home);
  chat.append('Add JSON output to the report command.');
  const initial=await f.makeTask();
  const scope={contractHash:initial.contractHash,approvalPhrase:initial.approvalPhrase,userMessageRef:`native:${thread}`};
  await assert.rejects(call(f.engine,'approve_scope',scope),hasCode('USER_APPROVAL_NOT_OBSERVED'));
  chat.append(initial.approvalPhrase);
  await call(f.engine,'approve_scope',scope);
  const {d}=await technicalDelivery(f);
  const pending=await call(f.engine,'request_human_review');
  const decision={candidateDigest:d.candidateDigest,decision:'accepted',approvalPhrase:pending.humanAcceptancePhrase,userMessageRef:`native:${thread}`};
  await assert.rejects(call(f.engine,'record_human_decision',decision),hasCode('USER_APPROVAL_NOT_OBSERVED'));
  chat.append(pending.humanAcceptancePhrase);
  assert.equal((await call(f.engine,'record_human_decision',decision)).state,'HUMAN_ACCEPTED');
  assert.equal(chat.userCount()-1,2);
});

test('a short natural reply requires an actual immediately preceding proposal for this exact contract',async t=>{
  const f=await setup(t);
  const chat=desktop(f.home);
  await f.makeTask();
  const context=await call(f.engine,'inspect_scope_authorization');
  chat.append('Would you like example output?',{type:'agentMessage'});
  chat.append('Dale');
  await assert.rejects(call(f.engine,'authorize_scope',await authorization(f.engine,'confirmation')),hasCode('USER_AUTHORIZATION_NOT_OBSERVED'));
  await assert.rejects(call(f.engine,'authorize_scope',await authorization(f.engine)),hasCode('USER_AUTHORIZATION_NOT_OBSERVED'));
  chat.append(context.scopeProposal,{type:'mcpToolCall'});
  chat.append('Sí.');
  await assert.rejects(call(f.engine,'authorize_scope',await authorization(f.engine,'confirmation')),hasCode('USER_AUTHORIZATION_NOT_OBSERVED'));
  chat.append(context.scopeProposal,{type:'agentMessage',phase:'analysis'});
  chat.append('Dale');
  await assert.rejects(call(f.engine,'authorize_scope',await authorization(f.engine,'confirmation')),hasCode('USER_AUTHORIZATION_NOT_OBSERVED'));
  const proposal=chat.append(context.scopeProposal,{type:'agentMessage'});
  chat.append('No');
  await assert.rejects(call(f.engine,'authorize_scope',await authorization(f.engine,'confirmation')),hasCode('USER_AUTHORIZATION_NOT_OBSERVED'));
  chat.append(context.scopeProposal,{type:'agentMessage'});
  const user=chat.append('Eso quiero.');
  const proof=await authorization(f.engine,'confirmation');
  await assert.rejects(call(f.engine,'authorize_scope',{...proof,contractHash:'f'.repeat(64)}),hasCode('SCOPE_VERSION_MISMATCH'));
  const approved=await call(f.engine,'authorize_scope',proof);
  assert.equal(approved.task.approval.kind,'confirmation');
  assert.deepEqual(approved.task.approval.observed,user);
  assert.notEqual(approved.task.approval.proposal.messageId,proposal.messageId);
});

test('stale, irrelevant, spoofed and cross-thread messages leave scope unapproved',async t=>{
  const f=await setup(t);
  const chat=desktop(f.home);
  await f.makeTask();
  const context=await call(f.engine,'inspect_scope_authorization');
  assert.equal(context.userMessageRef,null);
  const unrelated=chat.append('Implement PDF support in the mailer.');
  await assert.rejects(call(f.engine,'authorize_scope',await authorization(f.engine)),hasCode('USER_AUTHORIZATION_NOT_OBSERVED'));
  const wrongThread=chat.append('Add JSON output to the report command.',{nativeThread:otherThread});
  const args=await authorization(f.engine);
  await assert.rejects(call(f.engine,'authorize_scope',{...args,userMessageRef:wrongThread}),hasCode('USER_AUTHORIZATION_NOT_OBSERVED'));
  await assert.rejects(call(f.engine,'authorize_scope',{...args,userMessageRef:{...unrelated,messageId:'fabricated'}}),hasCode('USER_AUTHORIZATION_NOT_OBSERVED'));
  chat.append('Add JSON output to the report command.',{jsonType:'agentMessage'});
  await assert.rejects(call(f.engine,'authorize_scope',await authorization(f.engine)),hasCode('USER_AUTHORIZATION_NOT_OBSERVED'));
  chat.append('Add JSON output to the report command.',{at:Date.now()-25*60*60*1000});
  await assert.rejects(call(f.engine,'authorize_scope',await authorization(f.engine)),hasCode('USER_AUTHORIZATION_NOT_OBSERVED'));
  const prior=chat.append('Add JSON output to the report command.');
  chat.append('Stop.');
  await assert.rejects(call(f.engine,'authorize_scope',{...args,userMessageRef:prior}),hasCode('USER_AUTHORIZATION_NOT_OBSERVED'));
});

test('direct requests support structured and polite language while excluding examples and planning',async t=>{
  const f=await setup(t);
  const chat=desktop(f.home);
  await f.makeTask();
  for (const text of [
    'Only plan the work. Add JSON output to the report command.',
    'Please only plan the work. Add JSON output to the report command.',
    'Please do not make any changes. Add JSON output to the report command.',
    'Por favor, no cambies los archivos. Agrega JSON a report command.',
    'No hagas cambios. Actualiza report command para JSON.',
    'Do not implement JSON output. What would the report command look like?',
    "Don't implement. Add JSON output to the report command.",
    'Here is an example:\n\n> Add JSON output to the report command.',
    'For example:\n\n- Add JSON output to the report command.\n',
    'Quoted text:\n\n\x60\x60\x60text\nAdd JSON output to the report command.\n\x60\x60\x60',
    'If we decide to implement JSON output, update the report command.',
    'Research options for JSON output in the report command.',
    'We can talk about JSON for the report command. Yes.',
  ]) {
    chat.append(text);
    await assert.rejects(call(f.engine,'authorize_scope',await authorization(f.engine)),hasCode('USER_AUTHORIZATION_NOT_OBSERVED'),text);
  }
  chat.append('Tengo otro problema con esto.\n\nAPPROVE SCOPE previous release\n\nLuego ejecuta esto.\n\n## Seguimiento\n\n- Actualiza report command para que admita JSON.\n- Mantén la salida de texto existente.');
  assert.equal((await call(f.engine,'authorize_scope',await authorization(f.engine))).state,'APPROVED_FOR_IMPLEMENTATION');
  await f.makeTask(baseScope,'polite');
  chat.append("I'd like you to fix JSON output for the report command, but do not edit the tests.");
  assert.equal((await f.engine.call('authorize_scope',await authorization(f.engine,'request','polite'))).state,'APPROVED_FOR_IMPLEMENTATION');
});

test('a fresh natural item must explicitly authorize a material scope revision and assumptions must be resolved',async t=>{
  const f=await setup(t);
  const chat=desktop(f.home);
  chat.append('Implementa salida JSON para report command.');
  await f.makeTask();
  await call(f.engine,'authorize_scope',await authorization(f.engine));
  await f.makeTask({version:2,objective:'Add JSON output and CSV export to report command'},'expanded','task');
  const stale=await authorization(f.engine,'request','expanded');
  await assert.rejects(f.engine.call('authorize_scope',stale),hasCode('USER_AUTHORIZATION_NOT_OBSERVED'));
  chat.append('Add CSV export to the report command.',{at:Date.now()+5});
  assert.equal((await f.engine.call('authorize_scope',await authorization(f.engine,'request','expanded'))).state,'APPROVED_FOR_IMPLEMENTATION');
  const unresolved=await f.makeTask({assumptions:[{text:'Output contract unknown.',resolved:false}]},'unresolved');
  assert.equal(unresolved.state,'CLARIFYING');
  await assert.rejects(f.engine.call('authorize_scope',{...stale,taskId:'unresolved',
    contractHash:unresolved.contractHash,contractVersion:1}),hasCode('INVALID_STATE'));
});

test('explicit human acceptance and rejection require a separate candidate invitation and observed response',async t=>{
  for (const [choice,response] of [['accepted','Sí.'],['rejected','No lo acepto.']]) {
    await t.test(choice,async sub=>{
      const f=await setup(sub);
      const chat=desktop(f.home);
      chat.append('Add JSON output to the report command.');
      await f.makeTask();
      await call(f.engine,'authorize_scope',await authorization(f.engine));
      const {d}=await technicalDelivery(f);
      await call(f.engine,'request_human_review');
      const ctx=await call(f.engine,'inspect_human_decision');
      const args={decision:choice,candidateDigest:d.candidateDigest,deliveryId:d.id,userMessageRef:ctx.userMessageRef};
      await assert.rejects(call(f.engine,'record_natural_human_decision',args),hasCode('USER_AUTHORIZATION_NOT_OBSERVED'));
      chat.append(ctx.invitation,{type:'agentMessage',channel:'analysis'});
      const hiddenReply=chat.append(response,{at:Date.now()+5});
      await assert.rejects(call(f.engine,'record_natural_human_decision',{...args,userMessageRef:hiddenReply}),hasCode('USER_AUTHORIZATION_NOT_OBSERVED'));
      chat.append(ctx.invitation,{type:'agentMessage'});
      const user=chat.append(response,{at:Date.now()+5});
      await assert.rejects(call(f.engine,'record_natural_human_decision',{...args,userMessageRef:user,deliveryId:'wrong-delivery'}),hasCode('STALE_REVIEW'));
      const outcome=await call(f.engine,'record_natural_human_decision',{...args,userMessageRef:user});
      assert.equal(outcome.state,choice==='accepted'?'HUMAN_ACCEPTED':'HUMAN_REJECTED');
      assert.deepEqual(outcome.task.humanDecision.observed,user);
      assert.equal(outcome.task.humanDecision.candidateDigest,d.candidateDigest);
    });
  }
});

test('a technical correction resumes the same Lead and natural scope evidence without a new user reply',async t=>{
  const f=await setup(t);
  const chat=desktop(f.home);
  chat.append('Add JSON output to the report command.');
  await f.makeTask();
  await call(f.engine,'authorize_scope',await authorization(f.engine));
  const {lead,approval}=await technicalDelivery(f);
  await writeFile(f.file,'export const report = "{\\"extra\\":true}";\n');
  const invalidated=await call(f.engine,'request_human_review');
  assert.equal(invalidated.candidateInvalidated,true);
  assert.equal(invalidated.state,'REJECTED_FOR_CORRECTION');
  const resumed=await call(f.engine,'register_execution',{execution:lead});
  assert.equal(resumed.state,'IMPLEMENTING');
  assert.deepEqual(resumed.task.approval,approval);
  assert.equal(chat.userCount(),1);
});

test('current rollout distinguishes genuine user input from native environment and tool scaffolding',async t=>{
  const f=await setup(t);
  const date = new Date(parseInt(thread.replaceAll('-','').slice(0,12),16)).toISOString().slice(0,10);
  const folder=join(f.home,'sessions',...date.split('-'));
  await mkdir(folder,{recursive:true});
  const rollout=join(folder,`rollout-${date}-${thread}.jsonl`);
  await f.makeTask();
  const turn='rollout-turn';
  const timestamp=new Date().toISOString();
  const lines=[
    {type:'session_meta',payload:{id:thread}},
    {type:'event_msg',payload:{type:'task_started',turn_id:turn}},
  ];
  const item=(id,kind,role='user')=>({type:'response_item',payload:{type:'message',role,id,
    internal_chat_message_metadata_passthrough:{content_item_kinds:[kind],turn_id:turn},
    content:[{type:role==='user'?'input_text':'output_text',text:'Add JSON output to the report command.'}],
  }});
  const save=(later=timestamp)=>writeFile(rollout,lines.map((line,index)=>JSON.stringify({
    timestamp:index<5 ? timestamp : later,...line,
  })).join('\n')+'\n');
  lines.push(item('environment','environments.environment_context'),item('assistant','user.text','assistant'));
  await save();
  assert.equal((await call(f.engine,'inspect_scope_authorization')).userMessageRef,null);
  lines.push(item('real-user','user.text'));
  await save();
  const proof=await authorization(f.engine);
  assert.deepEqual(proof.userMessageRef,{source:'local_transcript',threadId:thread,turnId:turn,messageId:'real-user',itemLine:5});
  assert.equal((await call(f.engine,'authorize_scope',proof)).state,'APPROVED_FOR_IMPLEMENTATION');

  const taskId='contextual-rollout';
  await f.makeTask(baseScope,taskId);
  const {scopeProposal}=await f.engine.call('inspect_scope_authorization',{taskId});
  const afterDraft=new Date(Date.now()+100).toISOString();
  const withText=(record,text)=>({...record,payload:{...record.payload,content:[{...record.payload.content[0],text}]}});
  const hidden=withText(item('hidden','source.text','assistant'),scopeProposal);
  hidden.payload.phase='final_answer';
  hidden.channel='analysis';
  const firstReply=withText(item('first-reply','user.text'),'Dale.');
  lines.push(hidden,firstReply);
  await save(afterDraft);
  await assert.rejects(f.engine.call('authorize_scope',await authorization(f.engine,'confirmation',taskId)),hasCode('USER_AUTHORIZATION_NOT_OBSERVED'));
  const visible=withText(item('visible','source.text','assistant'),scopeProposal);
  visible.payload.phase='commentary';
  const finalReply=withText(item('final-reply','user.text'),'Sí.');
  lines.push(visible,finalReply);
  await save(afterDraft);
  const confirmed=await f.engine.call('authorize_scope',await authorization(f.engine,'confirmation',taskId));
  assert.equal(confirmed.task.approval.proposal.messageId,'visible');
});

test('the new state preserves existing legacy tasks and slots without writing the rollback ledger',async t=>{
  const f=await setup(t);
  const chat=desktop(f.home);
  const legacy=await f.makeTask();
  chat.append(legacy.approvalPhrase);
  await call(f.engine,'approve_scope',{contractHash:legacy.contractHash,approvalPhrase:legacy.approvalPhrase,userMessageRef:`native:${thread}`});
  await call(f.engine,'recommend_execution');
  await call(f.engine,'reserve_capacity',{reservationId:'prior-held',agentId:'prior-agent'});
  const legacyPath=join(f.state,'state.json');
  const legacyBytes=await readFile(legacyPath);
  const nextDirectory=join(f.home,'next-data');
  const nextEngine=()=>new RouterEngine(nextDirectory,catalog,{liveEnabled:false,billingApproved:false},fetch,
    {requireHaes:true,codexHome:f.home,previousDataDir:f.state});
  const [primary, second]=[nextEngine(),nextEngine()];
  const snapshots=await Promise.all([call(primary,'routing_status'),call(second,'routing_status')]);
  for(const snapshot of snapshots) {
    assert.equal(snapshot.task.approval.phrase,legacy.approvalPhrase);
    assert.equal(snapshot.capacity.held,1);
    assert.equal(snapshot.reservations[0].id,'prior-held');
  }
  const nextId='new-natural';
  await primary.call('create_task',{taskId:nextId,contract:legacy.task.contract});
  await primary.call('register_evaluator',{taskId:nextId,evaluator:{...evaluator,sessionId:thread,nativeAgentRef:thread}});
  chat.append('Add JSON output to the report command.');
  await primary.call('authorize_scope',await authorization(primary,'request',nextId));
  assert.deepEqual(await readFile(legacyPath),legacyBytes);
  await assert.rejects(f.engine.call('routing_status',{taskId:nextId}),hasCode('TASK_NOT_FOUND'));
  assert.equal((await nextEngine().call('routing_status',{taskId:nextId})).task.approval.kind,'request');
});
