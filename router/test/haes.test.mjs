import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { mkdtemp, mkdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { RouterEngine } from '../dist/engine.js';
import { captureCandidate } from '../dist/candidate.js';
import { readAdoptionBaseline } from '../dist/adoption-baseline.js';
import { catalog, contract, evaluator, execution, deliver, review } from './fixtures.mjs';

const taskId='task';
const nativeRef='native:01a2275a-c000-7000-8000-000000000001';
const hasCode=code=>error=>error.code===code;
const lead=execution({effort:'xhigh',nativeAgentRef:'01a2275a-c000-7000-8000-000000000002'});
const call=(engine,name,fields={})=>engine.call(name,{taskId,...fields});

async function setup(t, prepareBaseline, verifyAdoptionEvidence=async()=>true) {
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
  const baseline=await prepareBaseline?.({home,worktree});
  const evidence=new Set();
  const options={requireHaes:true,codexHome:home,...(verifyAdoptionEvidence?{verifyAdoptionEvidence}:{}),observeUser:async (_home,ref,phrase)=>(
    ref===nativeRef && evidence.has(phrase) ? {source:'local_transcript',threadId:ref.slice(7),itemLine:3} : undefined
  )};
  const engine=new RouterEngine(join(home,'router'),catalog,{liveEnabled:false,billingApproved:false},fetch,options);
  const scope=contract({haes:{worktree,baseRevision:git('rev-parse','HEAD'),...(baseline?.digest?{adoptionBaselineDigest:baseline.digest}:{})},requiredReviews:[],
    requiredValidation:[{id:'primary_probe',description:'Compare fixture outcome',by:'primary'}]});
  const created=await call(engine,'create_task',{contract:scope});
  await call(engine,'register_evaluator',{evaluator});
  const approval={contractHash:created.contractHash,approvalPhrase:created.approvalPhrase,userMessageRef:nativeRef};
  return {engine,evidence,feature,approval,worktree,git,baseline};
}

const adoptedPath='.haes/config.json';
const adoptedBytes='{"schema":"fixture"}\n';
const adoptionPhrase='APPROVE HAES INIT 0000000000000001';
function seedBaseline(overrides={}, {pin=true, artifact=adoptedPath}={}) {
  return async ({home,worktree})=>{
    const file=join(worktree,artifact);
    await mkdir(dirname(file),{recursive:true});
    await writeFile(file,adoptedBytes);
    const snapshot=captureCandidate(worktree);
    const receipt={
      schema:'haes.repository.adoption-baseline.v1',
      worktree:snapshot.worktree,
      baseRevision:snapshot.baseRevision,
      candidateDigest:snapshot.candidateDigest,
      session:nativeRef.slice(7),
      approvalPhrase:adoptionPhrase,
      challenge:{fixture:true},
      entries:snapshot.manifest.filter(entry=>snapshot.changedFiles.includes(entry.path)),
      ...overrides,
    };
    const contents=JSON.stringify(receipt)+'\n';
    const digest=createHash('sha256').update(contents).digest('hex');
    const receiptPath=join(home,'haes-core','repositories','baselines',digest+'.json');
    await mkdir(dirname(receiptPath),{recursive:true});
    await writeFile(receiptPath,contents);
    return {file,digest:pin?digest:undefined,receiptPath,contents};
  };
}

async function reserve(engine,reservationId,agentId,nativeAgentRef,parentAgentId) {
  await call(engine,'reserve_capacity',{reservationId,agentId,...(parentAgentId?{parentAgentId}:{})});
  await call(engine,'mark_spawn_attempt',{reservationId});
  await call(engine,'bind_reservation',{reservationId,observation:{status:'running',source:'caller_report',at:new Date().toISOString(),nativeRef:nativeAgentRef,evidenceRef:'fixture:spawn'}});
}

async function start(t, prepareBaseline, verifyAdoptionEvidence) {
  const f=await setup(t,prepareBaseline,verifyAdoptionEvidence);
  const {engine,evidence,approval}=f;
  evidence.add(approval.approvalPhrase);
  if(prepareBaseline)evidence.add(adoptionPhrase);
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
  const {engine,evidence,feature,approval,git}=await setup(t);
  await assert.rejects(engine.call('create_task',{taskId:'legacy',contract:contract()}),hasCode('HAES_SCOPE_REQUIRED'));
  await assert.rejects(call(engine,'approve_scope',approval),hasCode('USER_APPROVAL_NOT_OBSERVED'));
  evidence.add(approval.approvalPhrase);
  await writeFile(feature,'changed before approval');
  await assert.rejects(call(engine,'approve_scope',approval),hasCode('WORKTREE_BASE_NOT_CLEAN'));
  git('add','src/feature.ts');
  await writeFile(feature,'export const result = 3;\n');
  await assert.rejects(call(engine,'approve_scope',approval),hasCode('WORKTREE_BASE_NOT_CLEAN'));
  git('reset','--','src/feature.ts');
  const approved=await call(engine,'approve_scope',approval);
  assert.equal(approved.task.approval.observed.source,'local_transcript');
});

test('a pinned, natively approved adoption receipt permits scope and preserves its exact files in delivery',async t=>{
  let evidenceVerified=true;
  const f=await start(t,seedBaseline(),async()=>evidenceVerified);
  await writeFile(f.feature,'export const result = 4;\n');
  await writeFile(f.baseline.file,'changed adoption artifact');
  await assert.rejects(candidate(f),hasCode('ADOPTION_BASELINE_DRIFT'));
  await writeFile(f.baseline.file,adoptedBytes);
  f.git('add',adoptedPath);
  await assert.rejects(candidate(f),hasCode('ADOPTION_BASELINE_DRIFT'));
  f.git('reset','--',adoptedPath);
  await writeFile(f.baseline.receiptPath,'changed local receipt');
  await assert.rejects(candidate(f),hasCode('ADOPTION_BASELINE_INVALID'));
  await writeFile(f.baseline.receiptPath,f.baseline.contents);
  evidenceVerified=false;
  await assert.rejects(candidate(f),hasCode('ADOPTION_BASELINE_INVALID'));
  assert.equal((await call(f.engine,'routing_status')).task.deliveries.length,0);
  evidenceVerified=true;
  const delivery=await candidate(f);
  assert.deepEqual(delivery.candidate.changedFiles,[adoptedPath,'src/feature.ts']);
  assert.equal(delivery.candidate.manifest,undefined);
});

test('adoption files need an explicit receipt pin and an unchanged approval snapshot',async t=>{
  const unpinned=await setup(t,seedBaseline({}, {pin:false}));
  unpinned.evidence.add(unpinned.approval.approvalPhrase);
  unpinned.evidence.add(adoptionPhrase);
  await assert.rejects(call(unpinned.engine,'approve_scope',unpinned.approval),hasCode('WORKTREE_BASE_NOT_CLEAN'));

  const {engine,evidence,feature,baseline,approval,git}=await setup(t,seedBaseline());
  evidence.add(approval.approvalPhrase);
  await assert.rejects(call(engine,'approve_scope',approval),hasCode('ADOPTION_BASELINE_APPROVAL_NOT_OBSERVED'));
  evidence.add(adoptionPhrase);
  await writeFile(feature,'unrelated change before scope approval');
  await assert.rejects(call(engine,'approve_scope',approval),hasCode('ADOPTION_BASELINE_MISMATCH'));
  await writeFile(feature,'export const result = 3;\n');
  await writeFile(baseline.file,'changed adoption artifact');
  await assert.rejects(call(engine,'approve_scope',approval),hasCode('ADOPTION_BASELINE_MISMATCH'));
  await rm(baseline.file);
  await assert.rejects(call(engine,'approve_scope',approval),hasCode('ADOPTION_BASELINE_MISMATCH'));
  await writeFile(baseline.file,adoptedBytes);
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-qm','changed HEAD');
  await assert.rejects(call(engine,'approve_scope',approval),hasCode('WORKTREE_BASE_NOT_CLEAN'));
  assert.equal((await call(engine,'routing_status')).task.state,'AWAITING_SCOPE_APPROVAL');
});

test('receipt scope and native thread must match the adopted artifacts and feature approval',async t=>{
  const otherSession='01a2275a-c000-7000-8000-000000000009';
  const cases=[
    ['disallowed file',seedBaseline({}, {artifact:'unrelated.txt'}),'ADOPTION_BASELINE_INVALID'],
    ['unapproved index',seedBaseline({}, {artifact:'docs/INDEX.md'}),'ADOPTION_BASELINE_INVALID'],
    ['missing proof challenge',seedBaseline({challenge:undefined}),'ADOPTION_BASELINE_INVALID'],
    ['wrong worktree',seedBaseline({worktree:tmpdir()}),'ADOPTION_BASELINE_MISMATCH'],
    ['wrong tree digest',seedBaseline({candidateDigest:'b'.repeat(64)}),'ADOPTION_BASELINE_MISMATCH'],
    ['wrong thread',seedBaseline({session:otherSession}),'ADOPTION_BASELINE_APPROVAL_NOT_OBSERVED'],
  ];
  for(const [label,prepared,error] of cases)await t.test(label,async sub=>{
    const {engine,evidence,approval}=await setup(sub,prepared);
    evidence.add(approval.approvalPhrase);
    evidence.add(adoptionPhrase);
    await assert.rejects(call(engine,'approve_scope',approval),hasCode(error));
  });
});

test('native approval and an exact receipt alone do not authorize adoption evidence',async t=>{
  const {engine,evidence,approval}=await setup(t,seedBaseline(),null);
  evidence.add(approval.approvalPhrase);
  evidence.add(adoptionPhrase);
  await assert.rejects(call(engine,'approve_scope',approval),hasCode('ADOPTION_BASELINE_INVALID'));
  assert.equal((await call(engine,'routing_status')).task.state,'AWAITING_SCOPE_APPROVAL');
});

test('explicit index approval covers an index created during adoption',async t=>{
  const phrase='APPROVE HAES INIT WITH DOCS/INDEX.MD 0000000000000002';
  const {engine,evidence,approval}=await setup(t,seedBaseline({approvalPhrase:phrase}, {artifact:'docs/INDEX.md'}));
  evidence.add(approval.approvalPhrase);
  evidence.add(phrase);
  assert.equal((await call(engine,'approve_scope',approval)).state,'APPROVED_FOR_IMPLEMENTATION');
});

test('Windows host receipt read accepts the generated fixture', { skip:process.platform!=='win32' },async t=>{
  const {baseline,worktree}=await setup(t,seedBaseline());
  const home=dirname(worktree);
  const {digest}=baseline;
  const steps=[];
  const body=createHash('sha256');
  const statDetails=stat=>({
    directory:stat.isDirectory(), file:stat.isFile(), link:stat.isSymbolicLink(),
    device:String(stat.dev), inode:String(stat.ino), size:String(stat.size),
  });
  const summarizePath=value=>({
    absolute:isAbsolute(value), length:value.length, driveRooted:/^[a-z]:[/\\]/i.test(value),
    unc:value.startsWith('\\\\'), devicePath:value.startsWith('\\\\?\\'),
  });
  const summaries={
    lstatSync:{input:([target,options])=>({path:summarizePath(target),bigint:options?.bigint===true}),output:statDetails},
    openSync:{input:([target,flags])=>({path:summarizePath(target),flags}),output:()=>({opened:true})},
    fstatSync:{input:([,options])=>({bigint:options?.bigint===true}),output:statDetails},
    readSync:{input:()=>({}),output:(count,[,buffer,offset])=>{
      body.update(buffer.subarray(offset,offset+count));
      return {bytes:count};
    }},
    closeSync:{input:()=>({}),output:()=>({closed:true})},
  };
  const mocks=Object.entries(summaries).map(([name,summary])=>{
    const original=fs[name];
    return t.mock.method(fs,name,(...args)=>{
      const step={operation:name,...summary.input(args)};
      steps.push(step);
      try {
        const result=original(...args);
        Object.assign(step,summary.output(result,args));
        return result;
      } catch(error) {
        step.code=/^[A-Z][A-Z0-9_]+$/.test(error.code ?? '') ? error.code : 'UNKNOWN';
        throw error;
      }
    });
  });
  syncBuiltinESMExports();
  let receipt;
  try {
    receipt=readAdoptionBaseline(home,digest);
  } finally {
    for(const mock of mocks)mock.mock.restore();
    syncBuiltinESMExports();
  }
  const expected=JSON.parse(baseline.contents);
  assert.ok(receipt,JSON.stringify({
    node:process.versions.node,libuv:process.versions.uv,home:summarizePath(home),
    expectedWorktree:summarizePath(expected.worktree),baseRevisionLength:expected.baseRevision.length,
    expectedEntries:expected.entries.length,digestLength:digest.length,
    flags:{readOnly:fs.constants.O_RDONLY,noFollow:fs.constants.O_NOFOLLOW,nonBlock:fs.constants.O_NONBLOCK},
    bodyMatches:body.digest('hex')===digest,steps,
  }));
});

test('Windows receipt validation compares the device serial width shared by path and handle stats', {
  skip:process.platform!=='win32',
}, async t=>{
  const {baseline,worktree}=await setup(t,seedBaseline());
  const home=dirname(worktree);
  const {receiptPath,digest}=baseline;
  const statByPath=fs.lstatSync;
  let deviceBits=1n<<32n;
  let fileIdDelta=0n;
  const mock=t.mock.method(fs,'lstatSync',(target,options)=>{
    const stats=statByPath(target,options);
    if(target===receiptPath) {
      stats.dev=typeof stats.dev==='bigint' ? stats.dev+deviceBits : stats.dev+Number(deviceBits);
      stats.ino=typeof stats.ino==='bigint' ? stats.ino+fileIdDelta : stats.ino+Number(fileIdDelta);
    }
    return stats;
  });
  syncBuiltinESMExports();
  try {
    assert.ok(readAdoptionBaseline(home,digest),'The same file can have a wider path-stat volume ID.');
    deviceBits=1n;
    assert.equal(readAdoptionBaseline(home,digest),undefined,'A different known volume must be rejected.');
    deviceBits=1n<<32n;
    fileIdDelta=1n;
    assert.equal(readAdoptionBaseline(home,digest),undefined,'A different file ID must be rejected.');
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('approval rejects missing, corrupted, or redirected local receipt files',async t=>{
  const {engine,evidence,baseline,approval}=await setup(t,seedBaseline());
  evidence.add(approval.approvalPhrase);
  evidence.add(adoptionPhrase);
  await rm(baseline.receiptPath);
  await assert.rejects(call(engine,'approve_scope',approval),hasCode('ADOPTION_BASELINE_INVALID'));
  await writeFile(baseline.receiptPath,baseline.contents+'corruption');
  await assert.rejects(call(engine,'approve_scope',approval),hasCode('ADOPTION_BASELINE_INVALID'));
  await writeFile(baseline.receiptPath,baseline.contents);
  const directory=dirname(baseline.receiptPath);
  const moved=directory+'-redirected';
  await rename(directory,moved);
  await symlink(moved,directory,process.platform==='win32'?'junction':'dir');
  await assert.rejects(call(engine,'approve_scope',approval),hasCode('ADOPTION_BASELINE_INVALID'));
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
