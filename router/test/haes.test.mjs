import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RouterEngine } from '../dist/engine.js';
import { catalog, contract, evaluator, execution, deliver, review } from './fixtures.mjs';

const taskId='task';
const nativeRef='native:01a2275a-c000-7000-8000-000000000001';
const hasCode=code=>error=>error.code===code;
const lead=execution({effort:'xhigh',nativeAgentRef:'01a2275a-c000-7000-8000-000000000002'});
const call=(engine,name,fields={})=>engine.call(name,{taskId,...fields});

async function setup(t) {
  const home=await mkdtemp(join(tmpdir(),'haes-modern-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const worktree=join(home,'repo');
  await mkdir(join(worktree,'src'),{recursive:true});
  const git=(...args)=>execFileSync('git',['-C',worktree,...args],{encoding:'utf8'}).trim();
  git('init','-q');
  const feature=join(worktree,'src','feature.ts');
  await writeFile(feature,'export const result = 3;\n');
  git('add','--all');
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture');
  const evidence=new Set();
  const options={requireHaes:true,codexHome:home,observeUser:async (_home,ref,phrase)=>(
    ref===nativeRef && evidence.has(phrase) ? {source:'local_transcript',threadId:ref.slice(7),itemLine:3} : undefined
  )};
  const engine=new RouterEngine(join(home,'router'),catalog,{liveEnabled:false,billingApproved:false},fetch,options);
  const scope=contract({haes:{worktree,baseRevision:git('rev-parse','HEAD')},requiredReviews:[],
    requiredValidation:[{id:'primary_probe',description:'Compare fixture outcome',by:'primary'}]});
  const created=await call(engine,'create_task',{contract:scope});
  await call(engine,'register_evaluator',{evaluator});
  const approval={contractHash:created.contractHash,approvalPhrase:created.approvalPhrase,userMessageRef:nativeRef};
  return {engine,evidence,feature,approval,worktree};
}

async function reserve(engine,reservationId,agentId,nativeAgentRef,parentAgentId) {
  await call(engine,'reserve_capacity',{reservationId,agentId,...(parentAgentId?{parentAgentId}:{})});
  await call(engine,'mark_spawn_attempt',{reservationId});
  await call(engine,'bind_reservation',{reservationId,observation:{status:'running',source:'caller_report',at:new Date().toISOString(),nativeRef:nativeAgentRef,evidenceRef:'fixture:spawn'}});
}

async function start(t) {
  const f=await setup(t);
  const {engine,evidence,approval}=f;
  evidence.add(approval.approvalPhrase);
  await call(engine,'approve_scope',approval);
  const recommended=await call(engine,'recommend_execution');
  assert.deepEqual(recommended.task.recommendation.recommended,{model:'gpt-6.2-sol',effort:'xhigh'});
  await assert.rejects(call(engine,'register_execution',{execution:lead}),hasCode('NATIVE_RESERVATION_REQUIRED'));
  await reserve(engine,'lead',lead.agentId,lead.nativeAgentRef);
  await call(engine,'register_execution',{execution:lead});
  return f;
}

const docsNotRequired={outcome:'NOT_REQUIRED',justification:'The fixture changes an internal value with no durable contract change.',changedPaths:[],evidenceRefs:['fixture:scope-review']};
const docsBlocked={outcome:'BLOCKED',justification:'README is missing the changed behavior.',changedPaths:[],evidenceRefs:['fixture:README-review']};
const docsUpdated={outcome:'UPDATED',justification:'README now matches the verified fixture output.',changedPaths:['README.md'],evidenceRefs:['fixture:README-check']};

async function candidate(f,documentationGate=docsNotRequired) {
  const {candidate: snapshot}=await call(f.engine,'inspect_candidate');
  return deliver(f.engine,{candidateDigest:snapshot.candidateDigest,files:snapshot.changedFiles,documentationGate,
    tests:[{id:'unit',result:'passed',exitCode:0,evidenceRef:'test:fixture',candidateDigest:snapshot.candidateDigest}]});
}

const asPrimary=(d,checks=[],documentationGate=docsNotRequired)=>review(d,{reviewerAgentId:evaluator.agentId,reviewerSessionId:evaluator.sessionId,checks,documentationGate});
const primaryCheck=d=>({id:'primary_probe',result:'passed',exitCode:0,evidenceRef:'review:probe',candidateDigest:d.candidateDigest});

test('modern gate requires observed exact approval and a clean pinned Git worktree',async t=>{
  const {engine,evidence,feature,approval}=await setup(t);
  await assert.rejects(engine.call('create_task',{taskId:'legacy',contract:contract()}),hasCode('HAES_SCOPE_REQUIRED'));
  await assert.rejects(call(engine,'approve_scope',approval),hasCode('USER_APPROVAL_NOT_OBSERVED'));
  evidence.add(approval.approvalPhrase);
  await writeFile(feature,'changed before approval');
  await assert.rejects(call(engine,'approve_scope',approval),hasCode('WORKTREE_BASE_NOT_CLEAN'));
  await writeFile(feature,'export const result = 3;\n');
  const approved=await call(engine,'approve_scope',approval);
  assert.equal(approved.task.approval.observed.source,'local_transcript');
});

test('delivery files, validation and two independent acceptance decisions bind to one exact candidate',async t=>{
  const f=await start(t);
  await writeFile(f.feature,'export const result = 4;\n');
  await writeFile(join(f.worktree,'second.txt'),'in scope fixture');
  await assert.rejects(deliver(f.engine),hasCode('CANDIDATE_OMITTED_FILES'));
  const d=await candidate(f);
  await assert.rejects(call(f.engine,'record_review',{review:asPrimary(d)}),hasCode('ACCEPTANCE_BLOCKED'));
  await assert.rejects(call(f.engine,'record_review',{review:asPrimary(d,[{...primaryCheck(d),candidateDigest:'b'.repeat(64)}])}),hasCode('CHECK_CANDIDATE_MISMATCH'));
  const accepted=await call(f.engine,'record_review',{review:asPrimary(d,[primaryCheck(d)])});
  assert.equal(accepted.state,'TECHNICALLY_ACCEPTED');
  const pending=await call(f.engine,'request_human_review');
  const decision={decision:'accepted',candidateDigest:d.candidateDigest,approvalPhrase:pending.humanAcceptancePhrase,userMessageRef:nativeRef};
  await assert.rejects(call(f.engine,'record_human_decision',decision),hasCode('USER_APPROVAL_NOT_OBSERVED'));
  f.evidence.add(pending.humanAcceptancePhrase);
  const end=await call(f.engine,'record_human_decision',decision);
  assert.equal(end.state,'HUMAN_ACCEPTED');
  assert.equal(end.task.humanDecision.candidateDigest,d.candidateDigest);
});

test('filesystem drift invalidates review and correction retains the same lead',async t=>{
  const f=await start(t);
  await writeFile(f.feature,'export const result = 4;\n');
  const first=await candidate(f);
  await writeFile(f.feature,'export const result = 5;\n');
  const invalid=await call(f.engine,'record_review',{review:asPrimary(first,[primaryCheck(first)])});
  assert.equal(invalid.state,'REJECTED_FOR_CORRECTION');
  assert.equal(invalid.candidateInvalidated,true);
  assert.equal(invalid.orchestratorSessionId,lead.sessionId);
  await assert.rejects(call(f.engine,'register_execution',{execution:{...lead,nativeAgentRef:'different'}}),hasCode('SAME_SESSION_REQUIRED'));
  await call(f.engine,'register_execution',{execution:lead});
  const second=await candidate(f);
  assert.notEqual(first.candidateDigest,second.candidateDigest);
  await assert.rejects(call(f.engine,'record_review',{review:asPrimary(first,[primaryCheck(first)])}),hasCode('STALE_REVIEW'));
});

test('material delivery records a documentation result and binds updates to the Git candidate',async t=>{
  const f=await start(t);
  await writeFile(f.feature,'export const result = 4;\n');
  const {candidate: snapshot}=await call(f.engine,'inspect_candidate');
  await assert.rejects(deliver(f.engine,{files:snapshot.changedFiles,candidateDigest:snapshot.candidateDigest,tests:[]}),hasCode('DOCUMENTATION_GATE_REQUIRED'));
  await assert.rejects(candidate(f,docsUpdated),hasCode('DOCUMENTATION_PATH_OUTSIDE_CANDIDATE'));
  assert.equal((await call(f.engine,'routing_status')).task.deliveries.length,0);
});

test('BLOCKED documentation prevents acceptance and can be the sole reason to correct the same Lead',async t=>{
  const f=await start(t);
  await writeFile(f.feature,'export const result = 4;\n');
  const d=await candidate(f,docsBlocked);
  await assert.rejects(call(f.engine,'record_review',{review:asPrimary(d,[primaryCheck(d)])}),hasCode('ACCEPTANCE_BLOCKED'));
  const rejected=await call(f.engine,'record_review',{review:{...asPrimary(d,[primaryCheck(d)],docsBlocked),
    verdict:'rejected',correctiveActions:['Document the verified change in README.']}});
  assert.equal(rejected.state,'REJECTED_FOR_CORRECTION');
  assert.equal(rejected.orchestratorSessionId,lead.sessionId);
  await call(f.engine,'register_execution',{execution:lead});
  await writeFile(join(f.worktree,'README.md'),'The verified result is 4.\n');
  const corrected=await candidate(f,docsUpdated);
  const independent={...docsUpdated,evidenceRefs:['primary:read-source-and-ran-probe']};
  assert.equal((await call(f.engine,'record_review',{review:asPrimary(corrected,[primaryCheck(corrected)],independent)})).state,'TECHNICALLY_ACCEPTED');
});

test('principal omission, disagreement, or a BLOCKED verification prevents technical acceptance',async t=>{
  const f=await start(t);
  await writeFile(f.feature,'export const result = 4;\n');
  await writeFile(join(f.worktree,'README.md'),'The verified result is 4.\n');
  await writeFile(join(f.worktree,'diagram.mmd'),'graph TD; A-->B\n');
  const d=await candidate(f,docsUpdated);
  const base=asPrimary(d,[primaryCheck(d)],docsUpdated);
  const {documentationGate:_gate,...missing}=base;
  await assert.rejects(call(f.engine,'record_review',{review:missing}),hasCode('ACCEPTANCE_BLOCKED'));
  for(const wrong of [docsBlocked,docsNotRequired,{...docsUpdated,changedPaths:['diagram.mmd']}]) {
    await assert.rejects(call(f.engine,'record_review',{review:{...base,documentationGate:wrong}}),hasCode('ACCEPTANCE_BLOCKED'));
  }
  assert.equal((await call(f.engine,'routing_status')).task.state,'TECHNICAL_REVIEW');
});

test('a delivery recorded before the documentation gate still loads and requires a fresh decision',async t=>{
  const f=await start(t);
  await writeFile(f.feature,'export const result = 4;\n');
  const d=await candidate(f);
  await f.engine.store.transact(undefined,db=>{
    delete db.tasks.task.deliveries[0].documentationGate;
    return db;
  });
  assert.equal((await call(f.engine,'routing_status')).task.state,'TECHNICAL_REVIEW');
  await assert.rejects(call(f.engine,'record_review',{review:asPrimary(d,[primaryCheck(d)])}),hasCode('ACCEPTANCE_BLOCKED'));
});

test('DAG units follow dependencies, and a quarantined slot is never discarded on age',async t=>{
  const {engine}=await start(t);
  const unit=(task_id,dependencies)=>({task_id,dependencies,objective:'Fixture',owned_files:[task_id],read_scope:[],write_scope:[task_id],context_refs:[],interface_contract:'No shared writes',invariants:[],acceptance_criteria:['pass'],verification:['fixture'],assigned_model:'gpt-6-luna',reasoning_effort:'high',execution_status:'pending',escalation_policy:'Lead handles failure'});
  const plan=await call(engine,'submit_plan',{units:[unit('foundation',[]),unit('leaf',['foundation'])]});
  assert.deepEqual(plan.planAnalysis.criticalPath,['foundation','leaf']);
  await assert.rejects(call(engine,'update_plan_unit',{unitId:'leaf',status:'running'}),hasCode('PLAN_DEPENDENCIES_PENDING'));
  await call(engine,'update_plan_unit',{unitId:'foundation',status:'running'});
  await call(engine,'update_plan_unit',{unitId:'foundation',status:'completed'});
  assert.deepEqual((await call(engine,'inspect_plan')).analysis.ready,['leaf']);
  await reserve(engine,'leaf','worker','fixture-native-worker',lead.agentId);
  const statuses=await call(engine,'reconcile_reservation',{reservationId:'leaf',observation:{status:'not_found',nativeRef:'fixture-native-worker',source:'caller_report',at:new Date().toISOString(),evidenceRef:'fixture:lost'}});
  assert.equal(statuses.reservation.phase,'quarantined');
  assert.equal((await engine.call('routing_status',{})).capacity.held,2);
});
