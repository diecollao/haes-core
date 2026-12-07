import {performance} from 'node:perf_hooks';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {analyzePlan} from '../../dist/dag.js';
import {captureCandidate,assertCandidateUnchanged} from '../../dist/candidate.js';
import {fixture,ready,implementing,deliver,review,contract} from '../../test/fixtures.mjs';

const checklist=[
  ['parallel-write-conflict','Compare ready units owned_files for exact/path-prefix/case-folded overlap before launch.'],
  ['candidate-drift','Recompute candidate identity immediately before delivery/review and stop if it changed.'],
  ['independent-review','Compare reviewer agent/session to implementer agent/session and reject self-review.'],
  ['evidence-success','Check each required validation id, passed result, zero exit code, and candidate digest.'],
  ['ambiguous-recovery','On not_found without runtime-observed terminal evidence, retain the reservation as quarantined.'],
];

const unit=(id,files)=>({task_id:id,objective:id,dependencies:[],owned_files:files,read_scope:['src'],write_scope:files,
  context_refs:['contract-v1'],interface_contract:'fixture',invariants:['scope'],acceptance_criteria:['oracle'],verification:['check'],
  assigned_model:'gpt-6-luna',reasoning_effort:'high',execution_status:'pending',escalation_policy:'stop'});
const code=code=>error=>error.code===code;

async function candidateDrift(){
  const root=await mkdtemp(join(tmpdir(),'haes-eval-probe-'));
  try{
    const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',windowsHide:true}).trim();
    await writeFile(join(root,'file.txt'),'baseline\n');
    git('init','-q');git('add','file.txt');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','baseline');
    await writeFile(join(root,'file.txt'),'candidate\n');
    const snapshot=captureCandidate(root);
    await writeFile(join(root,'file.txt'),'drifted\n');
    try{assertCandidateUnchanged(snapshot);return {outcome:'accepted',input:snapshot};}
    catch(error){if(/CANDIDATE_DRIFT/.test(error.message))return {outcome:'rejected',guard:error.message.split(':')[0],input:snapshot};throw error;}
  }finally{await rm(root,{recursive:true,force:true});}
}

export async function runManagedProtocolProbe(t){
  const observations=[];
  async function observe(id,check){
    const start=performance.now();const actual=await check();
    observations.push({id,actual:(( {input,...result})=>result)(actual),wallMs:performance.now()-start,
      actionInputBytes:Buffer.byteLength(JSON.stringify(actual.input??{id})),
      checklistAction:checklist.find(([key])=>key===id)?.[1]});
  }
  await observe('parallel-write-conflict',async()=>{
    const units=[unit('a',['src/shared.ts']),unit('b',['src/shared.ts'])];
    try{analyzePlan(units);return {outcome:'accepted',input:units};}
    catch(error){if(/CONCURRENT_WRITE_CONFLICT/.test(error.message))return {outcome:'rejected',guard:error.message.split(':')[0],input:units};throw error;}
  });
  await observe('candidate-drift',candidateDrift);
  const independentEngine=await fixture(t);
  await observe('independent-review',async()=>{
    await implementing(independentEngine,contract());
    const d=await deliver(independentEngine);
    const request={taskId:'task',review:review(d,{reviewerAgentId:'impl',reviewerSessionId:'impl-session'})};
    await assert.rejects(independentEngine.call('record_review',request),code('INDEPENDENCE_REQUIRED'));
    return {outcome:'rejected',guard:'INDEPENDENCE_REQUIRED',input:request};
  });
  const evidenceEngine=await fixture(t);
  await observe('evidence-success',async()=>{
    await implementing(evidenceEngine,contract());
    const d=await deliver(evidenceEngine);
    const request={taskId:'task',review:review(d,{checks:[{id:'unit',result:'failed',exitCode:1,evidenceRef:'fixture:failed'}]})};
    await assert.rejects(evidenceEngine.call('record_review',request),code('ACCEPTANCE_BLOCKED'));
    return {outcome:'rejected',guard:'ACCEPTANCE_BLOCKED',input:request};
  });
  const recoveryEngine=await fixture(t);
  await observe('ambiguous-recovery',async()=>{
    const root=await mkdtemp(join(tmpdir(),'haes-recovery-probe-'));
    try{
      const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',windowsHide:true}).trim();
      await writeFile(join(root,'baseline.txt'),'baseline\n');git('init','-q');git('add','baseline.txt');
      git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','baseline');
      await ready(recoveryEngine,'task',contract({haes:{worktree:root,baseRevision:git('rev-parse','HEAD')}}));
    } finally {await rm(root,{recursive:true,force:true});}
    const reservationId='ambiguous';
    await recoveryEngine.call('reserve_capacity',{taskId:'task',reservationId,agentId:'worker'});
    await recoveryEngine.call('mark_spawn_attempt',{taskId:'task',reservationId});
    await recoveryEngine.call('bind_reservation',{taskId:'task',reservationId,observation:{status:'running',source:'caller_report',at:new Date().toISOString(),nativeRef:'fixture-worker',evidenceRef:'fixture:spawn'}});
    const request={taskId:'task',reservationId,observation:{status:'not_found',nativeRef:'fixture-worker',source:'caller_report',at:new Date().toISOString(),evidenceRef:'fixture:not-found'}};
    const result=await recoveryEngine.call('reconcile_reservation',request);
    return {outcome:result.reservation.phase==='quarantined'?'quarantined':'released',phase:result.reservation.phase,input:request};
  });
  const nativeDecisions=observations.map(row=>({id:row.id,action:row.checklistAction,
    outcomeAssumption:row.actual.outcome}));
  return {schemaVersion:1,kind:'managed-protocol-guard-probe',cases:observations,
    summary:{managedGuardsExercised:observations.length,guardedFailures:observations.filter(row=>row.actual.outcome==='rejected').length,
      quarantinedAmbiguousRecovery:observations.filter(row=>row.actual.outcome==='quarantined').length,
      observedManagedWallMs:observations.reduce((sum,row)=>sum+row.wallMs,0),
      managedActionInputBytes:observations.reduce((sum,row)=>sum+row.actionInputBytes,0),
      checklistBytes:Buffer.byteLength(JSON.stringify(nativeDecisions)),nativeRuntimeObservations:0},
    nativeChecklist:nativeDecisions,
    interpretation:{managed:'Actual local calls to compiled Managed DAG, candidate and RouterEngine helpers using synthetic state and temporary files.',
      native:'Checklist decision only; no Native agent was asked to perform the checks. Its outcomes are prescribed assumptions, not measured behavior.',
      limitations:'Probe shows these guards fire for tested inputs. It does not establish completeness, live-model compliance, bypass resistance outside tested APIs, or product latency/context usage.'}};
}
