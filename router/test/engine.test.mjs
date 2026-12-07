import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture,contract,execution,evaluator,specialist,ready,implementing,deliver,review,catalog } from './fixtures.mjs';
import { readFile,writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { digest, RouterEngine } from '../dist/engine.js';
const code=(expected)=>e=>e.code===expected;
test('ambiguous assumptions block approval; no approval permits routing/start; strict inputs',async t=>{
 const e=await fixture(t);await e.call('create_task',{taskId:'task',contract:contract({assumptions:[{text:'Need target environment',resolved:false,significant:true}]})});
 assert.equal((await e.call('routing_status',{taskId:'task'})).task.state,'CLARIFYING');
 await assert.rejects(e.call('recommend_execution',{taskId:'task'}),code('APPROVAL_REQUIRED'));
 await assert.rejects(e.call('register_execution',{taskId:'task',execution:execution()}),code('APPROVAL_REQUIRED'));
 await assert.rejects(e.call('approve_scope',{taskId:'task',contractHash:'a'.repeat(64),approvalPhrase:'yes',userMessageRef:'user:1'}),code('INVALID_STATE'));
 await assert.rejects(e.call('create_task',{taskId:'../outside',unexpected:true}));
});
test('approval exact phrase, immutable contract, version supersedes previous',async t=>{
 const e=await fixture(t);const created=await e.call('create_task',{taskId:'task',contract:contract()});
 await assert.rejects(e.call('approve_scope',{taskId:'task',contractHash:created.contractHash,approvalPhrase:'yes',userMessageRef:'user:1'}),code('EXACT_APPROVAL_REQUIRED'));
 await e.call('approve_scope',{taskId:'task',contractHash:created.contractHash,approvalPhrase:created.approvalPhrase,userMessageRef:'user:1'});
 await assert.rejects(e.call('submit_contract',{taskId:'task',contract:contract({objective:'Changed'})}),code('INVALID_STATE'));
 await e.call('create_task',{taskId:'task-v2',previousTaskId:'task',contract:contract({version:2})});
 assert.equal((await e.call('routing_status',{taskId:'task'})).task.state,'BLOCKED');
 await assert.rejects(e.call('recommend_execution',{taskId:'task'}),code('INVALID_STATE'));
});
test('delivery, specialist review then independent primary acceptance and human gate',async t=>{
 const e=await fixture(t);await implementing(e);const d=await deliver(e);
 await assert.rejects(e.call('request_human_review',{taskId:'task'}),code('INVALID_STATE'));
 const s=await e.call('record_review',{taskId:'task',review:review(d)});assert.equal(s.state,'TECHNICAL_REVIEW');
 const accepted=await e.call('record_review',{taskId:'task',review:review(d,{reviewerAgentId:evaluator.agentId,reviewerSessionId:evaluator.sessionId})});assert.equal(accepted.state,'TECHNICALLY_ACCEPTED');
 assert.equal((await e.call('request_human_review',{taskId:'task'})).state,'AWAITING_HUMAN_REVIEW');assert.ok(accepted.limitations[0].includes('caller reports'));
});
test('failed tests, missing criterion evidence, stale digest, self review and premature primary blocked',async t=>{
 const e=await fixture(t);await implementing(e);const d=await deliver(e,{tests:[{id:'unit',result:'failed',exitCode:1,evidenceRef:'unit:failure'}]});
 await assert.rejects(e.call('record_review',{taskId:'task',review:review(d)}),code('ACCEPTANCE_BLOCKED'));
 await assert.rejects(e.call('record_review',{taskId:'task',review:review(d,{reviewerAgentId:'impl',reviewerSessionId:'impl-session'})}),code('INDEPENDENCE_REQUIRED'));
 await assert.rejects(e.call('record_review',{taskId:'task',review:review(d,{candidateDigest:'b'.repeat(64)})}),code('STALE_REVIEW'));
 await assert.rejects(e.call('record_review',{taskId:'task',review:review(d,{criteria:[{criterionId:'C1',result:'passed',verification:'Assertion without evidence'}]})}));
});
test('primary cannot bypass required specialist reviews or change binding',async t=>{
 const e=await fixture(t);await implementing(e);const d=await deliver(e);
 await assert.rejects(e.call('record_review',{taskId:'task',review:review(d,{reviewerAgentId:evaluator.agentId,reviewerSessionId:evaluator.sessionId})}),code('REQUIRED_REVIEWS_PENDING'));
 await assert.rejects(e.call('register_specialist',{taskId:'task',specialistId:'reviewer',execution:specialist({agentId:'weak',sessionId:'weak-session',model:'gpt-6-luna',effort:'low'})}),code('FIXED_BINDING'));
});
test('three rejections produce same-session correction then BLOCKED',async t=>{
 const e=await fixture(t);await implementing(e);
 for(let i=1;i<=3;i++) {
  const d=await deliver(e,{candidateDigest:String(i).repeat(64)});
  const r=await e.call('record_review',{taskId:'task',review:review(d,{verdict:'rejected',criteria:[{criterionId:'C1',result:'failed',evidenceRef:'review:C1-failed',verification:'Observed wrong result'}],correctiveActions:['Return the expected result']})});
  assert.equal(r.orchestratorSessionId,'impl-session');assert.equal(r.task.failures,i);assert.ok(r.correctivePrompt.includes('Return the expected result'));
  if(i<3){assert.equal(r.state,'REJECTED_FOR_CORRECTION');await assert.rejects(e.call('register_execution',{taskId:'task',execution:execution({sessionId:'different'})}),code('SAME_SESSION_REQUIRED'));await e.call('register_execution',{taskId:'task',execution:execution()});}
  else assert.equal(r.state,'BLOCKED');
 }
});
test('slots count orchestrator, cross-task specialists and nested verified depth',async t=>{
 const e=await fixture(t,{...catalog,runtime:{...catalog.runtime,maxConcurrentAgents:3}});await implementing(e);
 await e.call('register_specialist',{taskId:'task',specialistId:'worker',execution:specialist({agentId:'worker',sessionId:'worker-session',role:'worker',parentAgentId:'impl'})});
 await assert.rejects(e.call('register_specialist',{taskId:'task',specialistId:'worker',execution:specialist({agentId:'overflow',sessionId:'overflow-session',role:'worker',parentAgentId:'impl'})}),code('AGENT_BUDGET_EXCEEDED'));
 await assert.rejects(e.call('register_specialist',{taskId:'task',specialistId:'worker',execution:specialist({agentId:'deep',sessionId:'deep-session',role:'worker',parentAgentId:'worker'})}),code('NESTED_DEPTH_UNVERIFIED'));
 await e.call('release_agent',{taskId:'task',agentId:'worker'});
 const e2=await fixture(t,{...catalog,runtime:{...catalog.runtime,nestedSupportVerified:false}});await implementing(e2);
 await assert.rejects(e2.call('register_specialist',{taskId:'task',specialistId:'worker',execution:specialist({agentId:'nested',sessionId:'nested-session',role:'worker',parentAgentId:'impl'})}),code('NESTED_UNVERIFIED'));
});
test('offline classification makes no request and records genuine source',async t=>{
 const e=await fixture(t);await ready(e);let calls=0;e.transport=async()=>{calls++;throw new Error('not allowed');};
 const result=await e.call('classify_task',{taskId:'task'});assert.equal(calls,0);assert.equal(result.task.classification.source,'offline_policy');
});
test('unapproved blank drafts serialize and stale revision updates fail',async t=>{
 const e=await fixture(t);const result=await e.call('create_task',{taskId:'blank'});assert.equal(result.state,'DRAFT');
 await assert.rejects(e.call('submit_contract',{taskId:'blank',expectedRevision:0,contract:contract()}),/Revision conflict/);
});
test('a weaker primary and matching native identity aliases are rejected',async t=>{
 const wrong=await fixture(t,{...catalog,runtime:{...catalog.runtime,primaryModel:'gpt-6.1-sol',primaryEffort:'medium'}});
 await wrong.call('create_task',{taskId:'task',contract:contract()});
 await assert.rejects(wrong.call('register_evaluator',{taskId:'task',evaluator:{...evaluator,model:'gpt-6.1-sol',effort:'medium'}}),code('PRIMARY_BINDING_REQUIRED'));
 const e=await fixture(t);const c=await e.call('create_task',{taskId:'task',contract:contract()});
 await e.call('register_evaluator',{taskId:'task',evaluator:{...evaluator,nativeAgentRef:'/root'}});
 await e.call('approve_scope',{taskId:'task',contractHash:c.contractHash,approvalPhrase:c.approvalPhrase,userMessageRef:'user:1'});await e.call('recommend_execution',{taskId:'task'});
 await assert.rejects(e.call('register_execution',{taskId:'task',execution:execution({nativeAgentRef:'/root'})}),code('INDEPENDENCE_REQUIRED'));
});

test('new tasks require GPT-6.2 Sol at xhigh as evaluator',async t=>{
 const e=await fixture(t);await e.call('create_task',{taskId:'task',contract:contract()});
 for(const binding of [
  {model:'gpt-6-astra',effort:'xhigh'},
  {model:'gpt-6.2-astra',effort:'xhigh'},
  {model:'gpt-6.1-sol',effort:'xhigh'},
  {model:'gpt-6.2-sol',effort:'high'},
  {model:'gpt-6.2-sol',effort:'max'},
  {model:'gpt-6.2-sol',effort:'ultra'},
 ])await assert.rejects(e.call('register_evaluator',{taskId:'task',evaluator:{...evaluator,...binding}}),code('PRIMARY_BINDING_REQUIRED'));
 await e.call('register_evaluator',{taskId:'task',evaluator});
 assert.equal((await e.call('routing_status',{taskId:'task'})).task.evaluator.model,'gpt-6.2-sol');
});

test('persisted Astra evaluator metadata loads without rewriting approved state',async t=>{
 const legacy=await fixture(t);const created=await ready(legacy);
 const legacyEvaluator={...evaluator,model:'gpt-6-astra'};
 await legacy.store.transact(undefined,db=>{db.tasks.task.evaluator=legacyEvaluator;return db;});
 const persisted=await readFile(legacy.store.directory+'/state.json','utf8');
 const upgraded=new RouterEngine(legacy.store.directory,catalog,{liveEnabled:false,billingApproved:false});
 const loaded=await upgraded.call('routing_status',{taskId:'task'});
 assert.equal(await readFile(legacy.store.directory+'/state.json','utf8'),persisted);
 assert.deepEqual(loaded.task.evaluator,legacyEvaluator);
 assert.equal(loaded.task.approval.hash,created.contractHash);
 await assert.rejects(upgraded.call('register_evaluator',{taskId:'task',evaluator:legacyEvaluator}),code('PRIMARY_BINDING_REQUIRED'));
});

test('legacy correction resumes the same orchestrator and accepts review after upgrade',async t=>{
 const legacy=await fixture(t);await implementing(legacy);
 // Reproduce records written by the previous router in this disposable store.
 await legacy.store.transact(undefined,db=>{
  const task=db.tasks.task;
  task.evaluator.model='gpt-6-astra';
  task.execution.model='gpt-6.1-sol';
  task.recommendation.recommended.model='gpt-6.1-sol';
  task.recommendation.hardFloor.model='gpt-6.1-sol';
  delete task.recommendation.rationale;
  return db;
 });
 const before=(await legacy.call('routing_status',{taskId:'task'})).task;
 const first=await deliver(legacy);
 await legacy.call('record_review',{taskId:'task',review:review(first,{verdict:'rejected',criteria:[{criterionId:'C1',result:'failed',evidenceRef:'review:legacy-failure',verification:'Observed incorrect result'}],correctiveActions:['Return the expected result']})});
 const catalogWithoutNewRoute = {
  ...catalog, models:catalog.models.map(model => model.id === 'gpt-6.2-sol' ? {...model, efforts:['low','xhigh']} : model),
 };
 // The legacy binding is still supported even when a new task would move to Sol 6.2/xhigh.
 const upgraded=new RouterEngine(legacy.store.directory,catalogWithoutNewRoute,{liveEnabled:false,billingApproved:false});
 const loaded = (await upgraded.call('routing_status',{taskId:'task'})).task;
 assert.equal('routingSignals' in loaded.contract,false);
 assert.equal('rationale' in loaded.recommendation,false);
 assert.deepEqual(loaded.approval,before.approval);
 assert.equal(loaded.approval.hash,'b48e0c6f952500cfaee378b42d0c9b36ad999bea41623d1164d7d65be58511d7');
 await assert.rejects(upgraded.call('register_execution',{taskId:'task',execution:execution({effort:'high'})}));
 await assert.rejects(upgraded.call('register_execution',{taskId:'task',execution:execution({model:'gpt-6.1-sol',sessionId:'different-session'})}),code('SAME_SESSION_REQUIRED'));
 await upgraded.call('register_execution',{taskId:'task',execution:before.execution});
 const corrected=await deliver(upgraded,{candidateDigest:'b'.repeat(64)});
 await upgraded.call('record_review',{taskId:'task',review:review(corrected)});
 const accepted=await upgraded.call('record_review',{taskId:'task',review:review(corrected,{reviewerAgentId:evaluator.agentId,reviewerSessionId:evaluator.sessionId})});
 assert.equal(accepted.state,'TECHNICALLY_ACCEPTED');
 assert.deepEqual(accepted.task.approval,before.approval);
 assert.deepEqual(accepted.task.evaluator,before.evaluator);
 assert.deepEqual(accepted.task.execution,before.execution);
 assert.equal(accepted.task.failures,1);
 assert.equal((await upgraded.call('request_human_review',{taskId:'task'})).state,'AWAITING_HUMAN_REVIEW');
});

for(const [risk,effort] of [['critical','xhigh'],['high','medium']])test(`legacy Sol ${effort} cannot resume a ${risk} task below its floor`,async t=>{
 const legacy=await fixture(t);await implementing(legacy,contract({risk}));
 await legacy.store.transact(undefined,db=>{
  const task=db.tasks.task;
  task.evaluator.model='gpt-6-astra';
  task.execution.model='gpt-6.1-sol';
  task.execution.effort=effort;
  task.recommendation.recommended.model='gpt-6.1-sol';
  task.recommendation.recommended.effort=effort;
  return db;
 });
 const executionBefore=(await legacy.call('routing_status',{taskId:'task'})).task.execution;
 const first=await deliver(legacy);
 await legacy.call('record_review',{taskId:'task',review:review(first,{verdict:'rejected',criteria:[{criterionId:'C1',result:'failed',evidenceRef:'review:critical-failure',verification:'Observed incorrect result'}],correctiveActions:['Return the expected result']})});
 const upgraded=new RouterEngine(legacy.store.directory,catalog,{liveEnabled:false,billingApproved:false});
 await assert.rejects(upgraded.call('register_execution',{taskId:'task',execution:executionBefore}));
 assert.equal((await upgraded.call('routing_status',{taskId:'task'})).task.state,'REJECTED_FOR_CORRECTION');
});
test('checksummed malformed persisted classification fails schema validation',async t=>{
 const e=await fixture(t);await ready(e);await e.call('classify_task',{taskId:'task'});
 // This test deliberately tampers only with its own disposable data directory.
 const path=e.store.directory+'/state.json';const env=JSON.parse(await readFile(path,'utf8'));
 env.data.tasks.task.classification={source:'live_decisions',hints:{risk:'low'},predicates:[{name:'independent',probability:10}]};
 env.digest=createHash('sha256').update(JSON.stringify({revision:env.revision,data:env.data})).digest('hex');await writeFile(path,JSON.stringify(env));
 await assert.rejects(e.call('routing_status',{taskId:'task'}),/corruption|invalid data/);
});
test('classification is cached by immutable approved contract and concurrent reservation blocks duplicate calls',async t=>{
 const e=await fixture(t);await ready(e);let calls=0;const original=e.transport;
 e.decisionConfig.liveEnabled=true;e.decisionConfig.billingApproved=true;e.decisionConfig.apiKey='test-key';
 let resolve;const pending=new Promise(r=>resolve=r);e.transport=async()=>{calls++;await pending;return new Response('unauthorized secret',{status:401});};
 const first=e.call('classify_task',{taskId:'task'});
 while(calls===0)await new Promise(r=>setTimeout(r,5));
 await e.call('create_task',{taskId:'unrelated'});
 await assert.rejects(e.call('classify_task',{taskId:'task'}),code('CLASSIFICATION_PENDING'));
 resolve();const result=await first;const second=await e.call('classify_task',{taskId:'task'});assert.equal(calls,1);assert.equal(second.cached,true);assert.deepEqual(second.task.classification,result.task.classification);assert.equal(result.task.classification.estimatedCostUsd,null);e.transport=original;
});
test('expired classification reservation recovers conservatively without a paid replay',async t=>{
 const e=await fixture(t);await ready(e);let calls=0;e.transport=async()=>{calls++;throw new Error('must not replay');};
 await e.store.transact(undefined,db=>{const task=db.tasks.task;task.classification={source:'pending_decisions',live:false,startedAt:'2000-01-01T00:00:00.000Z',reservationId:'00000000-0000-4000-8000-000000000000',contractHash:task.approval.hash};return db;});
 const result=await e.call('classify_task',{taskId:'task'});assert.equal(result.recovered,true);assert.equal(result.task.classification.error,'CLASSIFICATION_INTERRUPTED');assert.equal(result.task.classification.estimatedCostUsd,null);assert.equal(calls,0);
 assert.equal((await e.call('recommend_execution',{taskId:'task'})).task.recommendation.recommended.effort,'high');
});

test('the approved routing signals are hashed and a correction keeps its registered binding', async t => {
 const firstCatalog = {
  ...catalog, models:catalog.models.map(model => model.id === 'gpt-6-luna' ? {...model, efforts:['low','medium','xhigh']} : model),
 };
 const input = contract({domain:'research', risk:'low', routingSignals:{workType:'bounded_research', reasoningDepth:'deep'}});
 const engine = await fixture(t, firstCatalog);
 const route = await implementing(engine, input);
 assert.notEqual(route.contractHash, digest(contract({...input, routingSignals:{...input.routingSignals, reasoningDepth:'exceptional'}})));
 assert.deepEqual(route.task.recommendation.recommended,{model:'gpt-6-luna',effort:'xhigh'});
 const first = await deliver(engine);
 await engine.call('record_review',{taskId:'task',review:review(first,{verdict:'rejected',blockers:['Incorrect answer'],correctiveActions:['Correct the answer']})});
 const restarted = new RouterEngine(engine.store.directory,catalog,{liveEnabled:false,billingApproved:false});
 const persisted = (await restarted.call('routing_status',{taskId:'task'})).task;
 await assert.rejects(restarted.call('register_execution',{taskId:'task',execution:{...persisted.execution,effort:'high'}}),code('EXECUTION_ROUTE_MISMATCH'));
 await assert.rejects(restarted.call('register_execution',{taskId:'task',execution:{...persisted.execution,sessionId:'changed'}}),code('SAME_SESSION_REQUIRED'));
 const resumed = await restarted.call('register_execution',{taskId:'task',execution:persisted.execution});
 assert.equal(resumed.state,'IMPLEMENTING');
 assert.deepEqual(resumed.task.execution,persisted.execution);
 assert.equal(resumed.task.approval.hash,route.contractHash);
 assert.deepEqual(resumed.task.contract.routingSignals,input.routingSignals);
});
