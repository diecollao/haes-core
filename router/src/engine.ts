import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute, join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { JsonStore } from './store.js';
import { available, meetsFloor, recommend, recommendationSchema, topBinding, withinRoutingLimit } from './policy.js';
import { classifyDecision, classificationSchema, DecisionError, type DecisionConfig } from './decisions.js';
import { candidateIdentitySchema, contractSchema, executionSchema, evaluatorSchema, deliverySchema, reviewSchema, states, ref, type Catalog, type Contract, type DocumentationGate } from './schema.js';
import { toolSchemas } from './tools.js';
import { captureCandidate, assertCandidateUnchanged, type CandidateEntry, type CandidateIdentity } from './candidate.js';
import {
  preservesAdoptionBaseline, readAdoptionBaseline, verifyAdoptionRequest, verifyInstalledAdoptionEvidence,
  type AdoptionBaseline, type VerifyAdoptionEvidence,
} from './adoption-baseline.js';
import { nativeThreadId, observeApproval } from './approval.js';
import type { NativeMessageRef } from './native-messages.js';
import {
  deliveryInvitation, inspectNativeAuthorization, naturalApprovalSchema, naturalDecisionSchema,
  observeNaturalAuthorization, scopeProposal,
} from './natural-authorization.js';
import { analyzePlan } from './dag.js';
import { reservationSchema, telemetrySchema, workUnitSchema } from './lifecycle-schema.js';
import { reserveCapacity, markSpawnAttempt, registerNative, heartbeatReservation, reconcileReservation, cancelUnspawned } from './lifecycle.js';
import { observeNativeClose, observedNativeThread } from './native-evidence.js';
import { inspectGitWorktree, listGitWorktrees, removeGitWorktreeIfUnchanged } from './worktree-git.js';
import {
  assertPublicationEndpoint, checkOsOpenFiles, createManagedCheckout, directChild, directoryId, eligiblePrune,
  managedWorktreeSchema, missingPath, nativeId, observeWorktreeActivity, removeScratchArea, repoIdentity, retainIntegration, safeGit, verifyPublication,
  type Activity, type ManagedWorktree, type Publication, type WorktreeClassification,
} from './worktree-lifecycle.js';

export function digest(value:unknown):string {
  const canonical=(v:any):any=>Array.isArray(v)?v.map(canonical):v && typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}
const observedApproval=z.object({
  source:z.enum(['local_transcript','desktop_thread_history']),threadId:z.string(),turnId:z.string().optional(),
  itemLine:z.number().int().positive().optional(),messageId:z.string().optional(),
}).strict();
const approvalSchema=z.union([
  z.object({hash:z.string().regex(/^[a-f0-9]{64}$/),phrase:z.string(),userMessageRef:z.string(),recordedAt:z.string(),observed:observedApproval.optional()}).strict(),
  naturalApprovalSchema,
]);
const humanDecisionSchema=z.union([
  z.object({decision:z.enum(['accepted','rejected']),candidateDigest:z.string(),deliveryId:z.string(),userMessageRef:ref,recordedAt:z.string(),observed:observedApproval.optional()}).strict(),
  naturalDecisionSchema,
]);
const taskSchema=z.object({
  id:z.string(), previousTaskId:z.string().optional(), state:z.enum(states), contract:contractSchema.optional(), approval:approvalSchema.optional(),
  classification:classificationSchema.optional(), recommendation:recommendationSchema.optional(),
  execution:executionSchema.optional(), evaluator:evaluatorSchema.optional(), executionReleased:z.boolean().default(false), specialists:z.array(executionSchema),
  deliveries:z.array(deliverySchema.extend({id:z.string(),candidate:candidateIdentitySchema.optional()})), reviews:z.array(reviewSchema.extend({id:z.string(),reviewerRosterId:z.string().optional(),primary:z.boolean()})),
  humanDecision:humanDecisionSchema.optional(),
  haesRequired:z.literal(true).optional(),
  worktrees:z.array(managedWorktreeSchema).max(100).optional(),
  plan:z.array(workUnitSchema).max(100).optional(),
  unitAttempts:z.record(z.string(),z.number().int().min(1).max(3)).optional(),
  legacyReconciliations:z.array(z.object({agentId:ref,nativeThreadId:ref,evidenceRef:ref,at:z.string(),execution:executionSchema}).strict()).optional(),
  telemetry:z.array(telemetrySchema).max(500).optional(),
  failures:z.number().int().min(0).max(10), failureLimit:z.number().int().min(1).max(10), blockers:z.array(z.string()),
  events:z.array(z.object({at:z.string(),action:z.string(),state:z.enum(states),signature:z.string()}).strict()),
}).strict();
export const databaseSchema=z.object({tasks:z.record(z.string(),taskSchema),reservations:z.array(reservationSchema).max(4000).optional()}).strict().superRefine((db,ctx)=>{
  const reservations=db.reservations??[];
  const refs=reservations.flatMap(r=>r.nativeRef?[r.nativeRef]:[]);
  if(new Set(reservations.map(r=>r.id)).size!==reservations.length || new Set(refs).size!==refs.length || reservations.some(r=>!db.tasks[r.taskId]))ctx.addIssue({code:'custom',message:'invalid reservation ledger'});
  for(const [key,t] of Object.entries(db.tasks)) {
    if(key!==t.id || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(key))ctx.addIssue({code:'custom',message:'invalid task key'});
    if(t.approval && (!t.contract || digest(t.contract)!==t.approval.hash))ctx.addIssue({code:'custom',message:'approved contract integrity mismatch'});
    if(t.approval && t.haesRequired && (!t.contract?.haes || !t.approval.observed))ctx.addIssue({code:'custom',message:'missing observed HAES approval'});
    if(t.approval && 'kind' in t.approval && (t.approval.contractVersion!==t.contract?.version ||
      t.approval.observed.threadId!==t.evaluator?.sessionId))ctx.addIssue({code:'custom',message:'invalid natural scope evidence'});
    if(t.humanDecision && 'kind' in t.humanDecision && (t.humanDecision.observed.threadId!==t.evaluator?.sessionId ||
      !t.deliveries.some(d=>d.id===t.humanDecision!.deliveryId && d.candidateDigest===t.humanDecision!.candidateDigest))) {
      ctx.addIssue({code:'custom',message:'invalid natural delivery evidence'});
    }
    if(t.worktrees?.some(w=>w.taskId!==t.id || w.contractHash!==t.approval?.hash || w.contractVersion!==t.contract?.version)
      || new Set(t.worktrees?.map(w=>w.id)).size!==(t.worktrees?.length??0))ctx.addIssue({code:'custom',message:'invalid managed worktree ledger'});
    if(!['DRAFT','CLARIFYING','AWAITING_SCOPE_APPROVAL'].includes(t.state) && !t.approval)ctx.addIssue({code:'custom',message:'missing approval'});
  }
});
type DB=z.infer<typeof databaseSchema>;
type Task=DB['tasks'][string];
export class RouterError extends Error {constructor(public code:string, message=code){super(message);this.name='RouterError';}}
const requireState=(t:Task,...allowed:Task['state'][])=>{if(!allowed.includes(t.state))throw new RouterError('INVALID_STATE',`Requires ${allowed.join(' or ')}; current state ${t.state}.`);};
const getTask=(db:DB,id:string)=>{const t=db.tasks[id];if(!t)throw new RouterError('TASK_NOT_FOUND');return t;};
const approved=(t:Task)=>{if(!t.contract || !t.approval || digest(t.contract)!==t.approval.hash)throw new RouterError('APPROVAL_REQUIRED');return t.contract;};
const event=(t:Task,action:string)=>{if(t.events.length>=500)throw new RouterError('HISTORY_LIMIT');t.events.push({at:new Date().toISOString(),action,state:t.state,signature:digest({state:t.state,blockers:t.blockers,failures:t.failures,delivery:t.deliveries.at(-1)?.id})});};
const limitations=['Unobserved identities and evidence references are caller reports. Local user-role observations trust the host history and do not authenticate account identity.','Native spawn/model selection are controlled by Codex. Candidate checks observe Git worktree contents, and review/test authorship remains cooperative.'];
const lifecycleTools=new Set(['reserve_capacity','mark_spawn_attempt','bind_reservation','heartbeat_reservation','reconcile_reservation','cancel_unspawned']);
const attestations=new Map<string, {event:string,source:'controlled_runner'|'caller_report'}>([
  ['reserve_capacity',{event:'reserve',source:'controlled_runner'}],['mark_spawn_attempt',{event:'spawn_attempt',source:'caller_report'}],
  ['bind_reservation',{event:'spawn',source:'caller_report'}],['reconcile_reservation',{event:'recovery',source:'caller_report'}],
  ['record_delivery',{event:'validation',source:'caller_report'}],['record_review',{event:'review',source:'caller_report'}],
  ['candidate_invalidated',{event:'failure',source:'controlled_runner'}],['record_human_decision',{event:'human_acceptance',source:'controlled_runner'}],
  ['record_natural_human_decision',{event:'human_acceptance',source:'controlled_runner'}],
]);
const legacyActive=(db:DB)=>Object.values(db.tasks).flatMap(t=>
  [...(t.execution && !t.executionReleased?[t.execution]:[]),...t.specialists].filter(e=>!db.reservations?.some(r=>r.taskId===t.id && r.agentId===e.agentId)));
type ObserveUser = (home:string, reference:string, phrase:string)=>Promise<z.infer<typeof observedApproval> | undefined>;
type RouterOptions = {requireHaes?:boolean, codexHome?:string, previousDataDir?:string, observeUser?:ObserveUser, worktreeRoot?:string,
  observeWorktreeOwner?:typeof observeWorktreeActivity, observeOpenFiles?:typeof checkOsOpenFiles,
  verifyAdoptionEvidence?:VerifyAdoptionEvidence};
const osProbe = fileURLToPath(new URL('../scripts/worktree-open-files.py',import.meta.url));
function candidateFor(contract:Contract, files?:string[]):{identity:CandidateIdentity;manifest:CandidateEntry[]} {
  if (!contract.haes) throw new RouterError('CANDIDATE_SCOPE_REQUIRED');
  try {
    const {manifest,...identity}=captureCandidate(contract.haes.worktree,{baseRevision:contract.haes.baseRevision,...(files?{declaredFiles:files}:{})});
    return {identity:candidateIdentitySchema.parse(identity),manifest};
  } catch(error) {
    const code=error instanceof Error ? /^CANDIDATE_[A-Z_]+/.exec(error.message)?.[0] : undefined;
    throw new RouterError(code ?? 'CANDIDATE_CAPTURE_FAILED');
  }
}
function requireAdoptionBaseline(home:string|undefined, digest:string) {
  const receipt=readAdoptionBaseline(home,digest);
  if(!receipt)throw new RouterError('ADOPTION_BASELINE_INVALID');
  return receipt;
}
function humanPhrase(t:Task,decision:'accepted'|'rejected') {
  return `${decision==='accepted'?'ACCEPT':'REJECT'} DELIVERY ${t.id} v${t.contract!.version} ${t.deliveries.at(-1)!.candidateDigest}`;
}
function evaluatorThread(t:Task) {
  const evaluator=t.evaluator;
  if(!evaluator || !nativeThreadId.test(evaluator.sessionId) ||
    (evaluator.nativeAgentRef && evaluator.nativeAgentRef!==evaluator.sessionId)) throw new RouterError('NATIVE_EVALUATOR_REQUIRED');
  return evaluator.sessionId;
}
function latestEvent(t:Task, ...actions:string[]) {
  const match=[...t.events].reverse().find(event=>actions.includes(event.action));
  return match ? Date.parse(match.at) : 0;
}
function earlierScope(db:DB,t:Task,message:NativeMessageRef) {
  let after=0;
  let previous=t.previousTaskId;
  const seen=new Set([t.id]);
  while(previous) {
    if(seen.has(previous))throw new RouterError('INVALID_SCOPE_LINEAGE');
    seen.add(previous);
    const prior=getTask(db,previous);
    const used=prior.approval?.observed;
    if(used?.threadId===message.threadId && ((used.source===message.source && used.messageId===message.messageId) ||
      (used.source!==message.source && used.turnId===message.turnId))) throw new RouterError('USER_AUTHORIZATION_NOT_OBSERVED');
    after=Math.max(after,prior.approval ? Date.parse(prior.approval.recordedAt) : latestEvent(prior,'create_task','submit_contract'));
    previous=prior.previousTaskId;
  }
  return after;
}
function documentationProblems(delivery:DocumentationGate|undefined,review:DocumentationGate|undefined):string[] {
  if(!delivery)return ['The Lead must record the documentation gate for this candidate.'];
  if(delivery.outcome==='BLOCKED')return ['The Lead reported a documentation blocker.'];
  if(!review)return ['The principal must independently record the documentation gate.'];
  if(review.outcome==='BLOCKED')return ['The principal found a documentation blocker.'];
  const claimed=new Set(delivery.changedPaths);
  if(delivery.outcome!==review.outcome || claimed.size!==review.changedPaths.length || review.changedPaths.some(path=>!claimed.has(path))) {
    return ['The independent documentation gate does not match the delivery outcome and paths.'];
  }
  return [];
}
export class RouterEngine {
  readonly store:JsonStore<DB>;
  constructor(dataDir:string, readonly catalog:Catalog, readonly decisionConfig:DecisionConfig, readonly transport:typeof fetch=fetch, private readonly options:RouterOptions={}) {
    this.store=new JsonStore(dataDir,v=>databaseSchema.parse(v),()=>({tasks:{}}),options.previousDataDir);
  }
  private async verifyAdoptionBaseline(digest:string, pinned?:AdoptionBaseline):Promise<AdoptionBaseline> {
    const home=this.options.codexHome;
    if(!home)throw new RouterError('ADOPTION_BASELINE_INVALID');
    const receipt=pinned ?? requireAdoptionBaseline(home,digest);
    let verified=false;
    try {
      const verify=this.options.verifyAdoptionEvidence ?? verifyInstalledAdoptionEvidence;
      verified=(await verify(home,digest,receipt))===true;
    } catch { /* Evidence verification must succeed explicitly. */ }
    if(!verified)throw new RouterError('ADOPTION_BASELINE_INVALID');
    // Local receipt bytes may change while native history or evidence is being checked.
    return requireAdoptionBaseline(home,digest);
  }
  async call(name:string,a:any):Promise<any> {
    const schema=toolSchemas[name as keyof typeof toolSchemas];
    if(!schema)throw new RouterError('UNKNOWN_TOOL');
    a=schema.parse(a);
    if(name.startsWith('worktree_'))return this.worktreeCall(name,a);
    if(name==='routing_status') {
      const current=await this.store.read();
      const reservations=current.data.reservations??[];
      const capacity={limit:this.catalog.runtime.maxConcurrentAgents,legacyUnknown:legacyActive(current.data).length,held:reservations.filter(r=>r.phase!=='released').length};
      return {ok:true,revision:current.revision,capacity,...(a.taskId?{task:getTask(current.data,a.taskId),reservations:reservations.filter(r=>r.taskId===a.taskId)}:{tasks:Object.values(current.data.tasks).map(t=>({taskId:t.id,state:t.state,failures:t.failures,blockerSignature:digest(t.blockers)}))}),limitations};
    }
    if(name==='inspect_plan') {
      const current=await this.store.read();
      const t=getTask(current.data,a.taskId);
      return {ok:true,revision:current.revision,taskId:t.id,units:t.plan??[],analysis:t.plan?analyzePlan(t.plan):null};
    }
    if(name==='inspect_candidate') {
      const current=await this.store.read();
      const t=getTask(current.data,a.taskId);
      requireState(t,'IMPLEMENTING','TECHNICAL_REVIEW','TECHNICALLY_ACCEPTED','AWAITING_HUMAN_REVIEW');
      return {ok:true,revision:current.revision,taskId:t.id,candidate:candidateFor(approved(t)).identity,limitations};
    }
    if(name==='inspect_scope_authorization' || name==='inspect_human_decision') {
      const current=await this.store.read();
      const t=getTask(current.data,a.taskId);
      const home=this.options.codexHome;
      if(!home || !t.contract?.haes)throw new RouterError('HAES_SCOPE_REQUIRED');
      const scope=name==='inspect_scope_authorization';
      requireState(t,scope?'AWAITING_SCOPE_APPROVAL':'AWAITING_HUMAN_REVIEW');
      const userMessageRef=await inspectNativeAuthorization(home,evaluatorThread(t));
      const contractHash=digest(t.contract);
      const last=t.deliveries.at(-1);
      return {ok:true,revision:current.revision,taskId:t.id,userMessageRef:userMessageRef??null,contractHash,
        contractVersion:t.contract.version,...(scope ? {scopeProposal:scopeProposal(t.id,t.contract,contractHash)} :
          {deliveryId:last!.id,candidateDigest:last!.candidateDigest,invitation:deliveryInvitation(t.id,t.contract,last!.id,last!.candidateDigest)})};
    }
    // Live calls happen outside the persistence lock. Commit only against the exact snapshot revision.
    let classification:any;
    let reservationId:string|undefined;
    let expected=a.expectedRevision as number|undefined;
    let observed:z.infer<typeof observedApproval>|undefined;
    let natural:Awaited<ReturnType<typeof observeNaturalAuthorization>>;
    let candidate:CandidateIdentity|undefined;
    let candidateDrift=false;
    const scopeAction=name==='approve_scope' || name==='authorize_scope';
    const naturalDecision=name==='record_natural_human_decision';
    if(scopeAction || naturalDecision || ['record_delivery','record_review','request_human_review','record_human_decision'].includes(name)) {
      const current=await this.store.read();
      const t=getTask(current.data,a.taskId);
      if(expected!==undefined && expected!==current.revision)throw new RouterError('STALE_REVISION');
      if(name==='authorize_scope' || naturalDecision) {
        const home=this.options.codexHome;
        const c=t.contract;
        if(!home || !c?.haes)throw new RouterError('HAES_SCOPE_REQUIRED');
        const thread=evaluatorThread(t);
        if(name==='authorize_scope') {
          requireState(t,'AWAITING_SCOPE_APPROVAL');
          if(a.contractHash!==digest(c) || a.contractVersion!==c.version)throw new RouterError('SCOPE_VERSION_MISMATCH');
          if(c.assumptions.some(item=>!item.resolved && item.significant!==false))throw new RouterError('UNRESOLVED_SCOPE');
          const after=earlierScope(current.data,t,a.userMessageRef);
          const challenge=a.kind==='request' ? {kind:'request' as const,contract:c,after} :
            {kind:'confirmation' as const,proposal:scopeProposal(t.id,c,a.contractHash),after:Math.max(after,latestEvent(t,'create_task','submit_contract'))};
          natural=await observeNaturalAuthorization(home,thread,a.userMessageRef,challenge);
        } else {
          requireState(t,'AWAITING_HUMAN_REVIEW');
          const last=t.deliveries.at(-1)!;
          if(last.id!==a.deliveryId || last.candidateDigest!==a.candidateDigest)throw new RouterError('STALE_REVIEW');
          natural=await observeNaturalAuthorization(home,thread,a.userMessageRef,{kind:'decision',decision:a.decision,
            invitation:deliveryInvitation(t.id,c,last.id,last.candidateDigest),after:latestEvent(t,'request_human_review')});
        }
        if(!natural)throw new RouterError('USER_AUTHORIZATION_NOT_OBSERVED');
        observed=natural.observed;
      }
      if(t.contract?.haes || (name==='record_human_decision' && this.options.codexHome)) {
        if(name==='approve_scope' || name==='record_human_decision') {
          if(name==='approve_scope') {
            requireState(t,'AWAITING_SCOPE_APPROVAL');
            if(a.approvalPhrase!==this.view(t).approvalPhrase || a.contractHash!==digest(t.contract))throw new RouterError('EXACT_APPROVAL_REQUIRED');
          } else {
            requireState(t,'AWAITING_HUMAN_REVIEW');
            if(a.approvalPhrase!==humanPhrase(t,a.decision) || a.candidateDigest!==t.deliveries.at(-1)!.candidateDigest)throw new RouterError('EXACT_HUMAN_DECISION_REQUIRED');
          }
          if(this.options.codexHome) observed=await (this.options.observeUser ?? observeApproval)(this.options.codexHome,a.userMessageRef,a.approvalPhrase);
          if((t.haesRequired || this.options.codexHome) && !observed)throw new RouterError('USER_APPROVAL_NOT_OBSERVED');
        }
        if(t.contract?.haes && scopeAction) {
          const home=this.options.codexHome;
          const baselineDigest=t.contract.haes.adoptionBaselineDigest;
          let receipt:AdoptionBaseline|undefined;
          if(baselineDigest) {
            const pinned=requireAdoptionBaseline(home,baselineDigest);
            if(!home || observed?.threadId!==pinned.session)throw new RouterError('ADOPTION_BASELINE_APPROVAL_NOT_OBSERVED');
            const authorized=Object.hasOwn(pinned.challenge,'request')
              ? await verifyAdoptionRequest(home,pinned)
              : (await (this.options.observeUser ?? observeApproval)(home,`native:${pinned.session}`,pinned.approvalPhrase))?.threadId===pinned.session;
            if(!authorized)throw new RouterError('ADOPTION_BASELINE_APPROVAL_NOT_OBSERVED');
            receipt=await this.verifyAdoptionBaseline(baselineDigest,pinned);
          }
          const {identity,manifest}=candidateFor(t.contract);
          if(identity.headRevision!==identity.baseRevision || (!receipt && identity.changedFiles.length)) {
            throw new RouterError('WORKTREE_BASE_NOT_CLEAN');
          }
          if(receipt && (identity.candidateDigest!==receipt.candidateDigest ||
            identity.changedFiles.length!==receipt.entries.length || !preservesAdoptionBaseline(receipt,identity,manifest))) {
            throw new RouterError('ADOPTION_BASELINE_MISMATCH');
          }
        }
        if(t.contract?.haes && name==='record_delivery') {
          requireState(t,'IMPLEMENTING');
          const baselineDigest=t.contract.haes.adoptionBaselineDigest;
          const receipt=baselineDigest ? await this.verifyAdoptionBaseline(baselineDigest) : undefined;
          const {identity,manifest}=candidateFor(approved(t),a.delivery.files);
          if(receipt && !preservesAdoptionBaseline(receipt,identity,manifest))throw new RouterError('ADOPTION_BASELINE_DRIFT');
          candidate=identity;
          if(candidate.candidateDigest!==a.delivery.candidateDigest)throw new RouterError('CANDIDATE_DIGEST_MISMATCH');
        }
        if(t.contract?.haes && !scopeAction && name!=='record_delivery') {
          requireState(t,name==='record_review'?'TECHNICAL_REVIEW':name==='request_human_review'?'TECHNICALLY_ACCEPTED':'AWAITING_HUMAN_REVIEW');
          const last=t.deliveries.at(-1)?.candidate;
          if(!last)throw new RouterError('CANDIDATE_UNVERIFIED');
          try { assertCandidateUnchanged(last); }
          catch(error) {
            if(!(error instanceof Error) || !/^CANDIDATE_(DRIFT|CHANGED_DURING_CAPTURE)$/.test(error.message))throw new RouterError('CANDIDATE_RECHECK_FAILED');
            candidateDrift=true;
          }
        }
        expected=current.revision;
      }
    }
    if(name==='classify_task') {
      const current=await this.store.read(); const t=getTask(current.data,a.taskId); const c=approved(t);
      requireState(t,'APPROVED_FOR_IMPLEMENTATION','ROUTING');
      if(expected!==undefined && expected!==current.revision)throw new RouterError('STALE_REVISION');
      if(t.classification?.source==='pending_decisions') {
        if(Date.now()-Date.parse(t.classification.startedAt)<120000)throw new RouterError('CLASSIFICATION_PENDING');
        // At most 3 requests x 30s plus bounded backoff. Never replay an expired paid request.
        const pendingId=t.classification.reservationId;
        const recovered=await this.store.transact(undefined,db=>{const task=getTask(db,a.taskId);if(task.classification?.source!=='pending_decisions' || task.classification.reservationId!==pendingId)throw new RouterError('RESERVATION_CHANGED');task.classification={source:'conservative_policy',live:false,error:'CLASSIFICATION_INTERRUPTED',hints:{risk:c.risk,complexity:'unknown',domain:c.domain,confidence:0},estimatedCostUsd:null,costIsEstimate:true,usageUnknown:true};task.blockers=['Classification interrupted; usage and cost unknown. Conservative routing applies; no paid replay.'];event(task,'recover_classification');return db;});
        return {ok:true,revision:recovered.revision,...this.view(getTask(recovered.data,a.taskId)),recovered:true,limitations};
      }
      if(t.classification)return {ok:true,revision:current.revision,...this.view(t),cached:true,limitations};
      reservationId=randomUUID();
      await this.store.transact(current.revision,db=>{const task=getTask(db,a.taskId);task.classification={source:'pending_decisions',live:false,startedAt:new Date().toISOString(),reservationId:reservationId!,contractHash:digest(c)};return db;});
      expected=undefined;
      try {classification=await classifyDecision(c,this.decisionConfig,this.transport);} catch(e) {
        classification={source:'conservative_policy',live:false,error:e instanceof DecisionError?e.code:'CLASSIFICATION_FAILED',hints:{risk:c.risk,complexity:'unknown',domain:c.domain,confidence:0},estimatedCostUsd:null,costIsEstimate:true,usageUnknown:true};
      }
    }
    let result:any;
    const committed=await this.store.transact(expected,db=>{
      if(name==='create_task') {
        if(db.tasks[a.taskId])throw new RouterError('TASK_EXISTS');
        if(Object.keys(db.tasks).length>=500)throw new RouterError('TASK_LIMIT');
        const contract=a.contract?contractSchema.parse(a.contract):undefined;
        if(a.previousTaskId) {const prior=getTask(db,a.previousTaskId);if(!prior.contract || !contract || contract.version<=prior.contract.version)throw new RouterError('NEW_VERSION_REQUIRED');if(!['TECHNICALLY_ACCEPTED','HUMAN_ACCEPTED','HUMAN_REJECTED'].includes(prior.state)){prior.state=prior.approval?'BLOCKED':'CLARIFYING';prior.blockers=[`Superseded by task ${a.taskId}; implementation paused pending new scope approval.`];}event(prior,'superseded');}
        const t:Task={id:a.taskId,...(a.previousTaskId?{previousTaskId:a.previousTaskId}:{}),...(this.options.requireHaes?{haesRequired:true}:{}),state:'DRAFT',...(contract?{contract}:{}),executionReleased:false,specialists:[],deliveries:[],reviews:[],failures:0,failureLimit:a.failureLimit??3,blockers:[],events:[]};
        if(contract)this.setDraft(t,contract); db.tasks[t.id]=t;event(t,name);result=this.view(t);return db;
      }
      const t=getTask(db,a.taskId);
      if(t.classification?.source==='pending_decisions' && name!=='classify_task')throw new RouterError('CLASSIFICATION_PENDING');
      if(candidateDrift) {
        t.failures++;
        t.blockers=['Candidate contents changed after delivery. Stabilize and submit a fresh candidate with fresh verification.'];
        t.state=t.failures>=t.failureLimit || t.executionReleased?'BLOCKED':'REJECTED_FOR_CORRECTION';
        event(t,'candidate_invalidated');
        this.telemetry(t,'candidate_invalidated');
        result={...this.view(t),candidateInvalidated:true,orchestratorSessionId:t.execution?.sessionId};
        return db;
      }
      if(lifecycleTools.has(name)) {
        const c=approved(t);
        if(!c.haes)throw new RouterError('HAES_SCOPE_REQUIRED');
        result=this.lifecycle(db,t,name,a);
        event(t,name);
        this.telemetry(t,name);
        return db;
      }
      switch(name) {
        case 'submit_contract': {
          requireState(t,'DRAFT','CLARIFYING','AWAITING_SCOPE_APPROVAL');
          if(t.approval)throw new RouterError('IMMUTABLE_CONTRACT');
          this.setDraft(t,contractSchema.parse(a.contract));break;
        }
        case 'clarify': {
          requireState(t,'DRAFT','CLARIFYING','AWAITING_SCOPE_APPROVAL');
          t.state='CLARIFYING';t.blockers=a.notes;break;
        }
        case 'approve_scope': {
          requireState(t,'AWAITING_SCOPE_APPROVAL'); if(!t.contract)throw new RouterError('MISSING_CONTRACT');
          const hash=digest(t.contract);const phrase=`APPROVE SCOPE ${t.id} v${t.contract.version} ${hash}`;
          if(a.contractHash!==hash || a.approvalPhrase!==phrase)throw new RouterError('EXACT_APPROVAL_REQUIRED');
          t.approval={hash,phrase,userMessageRef:a.userMessageRef,recordedAt:new Date().toISOString(),...(observed?{observed}:{})};t.state='APPROVED_FOR_IMPLEMENTATION';break;
        }
        case 'authorize_scope': {
          requireState(t,'AWAITING_SCOPE_APPROVAL');
          t.approval={kind:a.kind,hash:a.contractHash,contractVersion:a.contractVersion,recordedAt:new Date().toISOString(),
            observed:natural!.observed,...(natural!.predecessor ? {proposal:natural!.predecessor} : {})};
          t.state='APPROVED_FOR_IMPLEMENTATION';break;
        }
        case 'classify_task': {
          const c=approved(t);
          if(t.classification?.source!=='pending_decisions' || t.classification.reservationId!==reservationId || t.classification.contractHash!==digest(c))throw new RouterError('RESERVATION_CHANGED');
          t.classification=classification;
          // A newer scope may have superseded this task while its request was in flight.
          if(t.state!=='BLOCKED')t.state='ROUTING';break;
        }
        case 'recommend_execution': {
          const contract=approved(t);requireState(t,'APPROVED_FOR_IMPLEMENTATION','ROUTING');
          const rec=this.recommendTask(t,contract); t.recommendation=rec;t.blockers=rec.issues;t.state=rec.blocked?'BLOCKED':'ROUTING';break;
        }
        case 'register_evaluator': {
          requireState(t,'DRAFT','CLARIFYING','AWAITING_SCOPE_APPROVAL','APPROVED_FOR_IMPLEMENTATION','ROUTING');
          const e=evaluatorSchema.parse(a.evaluator);
          if(t.evaluator && digest(t.evaluator)!==digest(e))throw new RouterError('IMMUTABLE_EVALUATOR');
          if((!this.catalog.haesRolePolicy && (e.model!==topBinding.model || e.effort!==topBinding.effort ||
              e.model!==this.catalog.runtime.primaryModel || e.effort!==this.catalog.runtime.primaryEffort)) ||
            (this.catalog.haesRolePolicy && ((this.catalog.runtime.primaryModel && e.model!==this.catalog.runtime.primaryModel) ||
              (this.catalog.runtime.primaryEffort && e.effort!==this.catalog.runtime.primaryEffort))) ||
            !available(this.catalog,e.model,e.effort))throw new RouterError('PRIMARY_BINDING_REQUIRED');
          t.evaluator=e;break;
        }
        case 'register_execution': {
          const c=approved(t);requireState(t,'ROUTING','REJECTED_FOR_CORRECTION');
          if(!t.evaluator)throw new RouterError('PRIMARY_EVALUATOR_REQUIRED');
          const e=executionSchema.parse(a.execution);const rec=this.recommendTask(t,c);
          if(e.agentId===t.evaluator.agentId || e.sessionId===t.evaluator.sessionId || e.nativeAgentRef && e.nativeAgentRef===t.evaluator.nativeAgentRef)throw new RouterError('INDEPENDENCE_REQUIRED');
          if(rec.blocked)throw new RouterError('ROUTE_BLOCKED',rec.issues.join(' '));
          if(!t.execution && !this.catalog.haesRolePolicy && (t.evaluator.model!==topBinding.model || t.evaluator.effort!==topBinding.effort))throw new RouterError('PRIMARY_BINDING_REQUIRED');
          const binding=t.execution ?? rec.recommended;
          if(e.role!=='orchestrator' || e.model!==binding.model || e.effort!==binding.effort || !meetsFloor(e,rec.hardFloor,this.catalog))throw new RouterError('EXECUTION_ROUTE_MISMATCH');
          if(t.execution && (e.agentId!==t.execution.agentId || e.sessionId!==t.execution.sessionId || e.nativeAgentRef!==t.execution.nativeAgentRef))throw new RouterError('SAME_SESSION_REQUIRED');
          if(e.parentAgentId)throw new RouterError('ORCHESTRATOR_PARENT_NOT_SUPPORTED');
          this.validateExecution(e);
          if(c.haes)this.requireReservation(db,t,e);
          else if(!t.execution)this.checkSlots(db,e);
          t.execution=e;t.state='IMPLEMENTING';break;
        }
        case 'register_specialist': {
          const c=approved(t);requireState(t,'IMPLEMENTING','TECHNICAL_REVIEW');if(!t.execution)throw new RouterError('NO_EXECUTION');
          const e=executionSchema.parse(a.execution);this.validateExecution(e);
          if(e.role==='orchestrator')throw new RouterError('SPECIALIST_ROLE_REQUIRED');
          if(e.agentId===t.execution.agentId || e.sessionId===t.execution.sessionId || e.nativeAgentRef && e.nativeAgentRef===t.execution.nativeAgentRef)throw new RouterError('INDEPENDENCE_REQUIRED');
          if(e.agentId===t.evaluator?.agentId || e.sessionId===t.evaluator?.sessionId || e.nativeAgentRef && e.nativeAgentRef===t.evaluator?.nativeAgentRef)throw new RouterError('INDEPENDENCE_REQUIRED');
          if(t.specialists.some(s=>s.agentId===e.agentId || s.sessionId===e.sessionId))throw new RouterError('AGENT_EXISTS');
          const roster=this.catalog.specialists.find(s=>s.id===a.specialistId && (!s.project || s.project===c.project));
          if(!roster || roster.role!==e.role)throw new RouterError('SPECIALIST_UNAVAILABLE');
          if(roster.fixedBinding && (e.model!==roster.model || e.effort!==roster.effort))throw new RouterError('FIXED_BINDING');
          const parent=e.parentAgentId;
          if(parent && !this.catalog.runtime.nestedSupportVerified)throw new RouterError('NESTED_UNVERIFIED');
          if(parent && parent!==t.execution.agentId)throw new RouterError('NESTED_DEPTH_UNVERIFIED');
          if(c.haes)this.requireReservation(db,t,e);
          else this.checkSlots(db,e);
          t.specialists.push({...e,rosterId:roster.id});break;
        }
        case 'release_agent': {
          if(approved(t).haes || this.options.requireHaes)throw new RouterError('RECONCILIATION_REQUIRED');
          requireState(t,'IMPLEMENTING','TECHNICAL_REVIEW','REJECTED_FOR_CORRECTION','TECHNICALLY_ACCEPTED','AWAITING_HUMAN_REVIEW','BLOCKED');
          if(t.specialists.some(s=>s.parentAgentId===a.agentId))throw new RouterError('ACTIVE_CHILDREN');
          if(t.execution?.agentId===a.agentId) {
            requireState(t,'TECHNICALLY_ACCEPTED','AWAITING_HUMAN_REVIEW','BLOCKED');
            if(t.specialists.length)throw new RouterError('ACTIVE_CHILDREN');t.executionReleased=true;
          } else {
            if(!t.specialists.some(s=>s.agentId===a.agentId))throw new RouterError('SPECIALIST_NOT_FOUND');
            t.specialists=t.specialists.filter(s=>s.agentId!==a.agentId);
          }break;
        }
        case 'reconcile_legacy_agent': {
          if(approved(t).haes || !this.options.codexHome)throw new RouterError('LEGACY_RECONCILIATION_NOT_AVAILABLE');
          if(t.legacyReconciliations?.some(entry=>entry.agentId===a.agentId && entry.nativeThreadId===a.nativeThreadId))break;
          const existing=t.execution?.agentId===a.agentId ? t.execution : t.specialists.find(e=>e.agentId===a.agentId);
          if(!existing?.nativeAgentRef)throw new RouterError('NATIVE_REFERENCE_REQUIRED');
          const thread=observedNativeThread(this.options.codexHome,a.nativeThreadId);
          if(!thread || (existing.nativeAgentRef!==a.nativeThreadId && thread.agent_path!==existing.nativeAgentRef))throw new RouterError('NATIVE_REFERENCE_CONFLICT');
          const evidenceRef=observeNativeClose(this.options.codexHome,a.observerThreadId,a.nativeThreadId);
          if(!evidenceRef)throw new RouterError('NATIVE_CLOSE_NOT_OBSERVED');
          if(t.execution?.agentId===a.agentId) {
            if(t.specialists.length)throw new RouterError('ACTIVE_CHILDREN');
            t.executionReleased=true;
            this.noteLeadClosed(t);
          } else {
            t.specialists=t.specialists.filter(e=>e.agentId!==a.agentId);
          }
          (t.legacyReconciliations??=[]).push({agentId:a.agentId,nativeThreadId:a.nativeThreadId,evidenceRef,at:new Date().toISOString(),execution:existing});
          break;
        }
        case 'record_delivery': {
          const contract=approved(t);requireState(t,'IMPLEMENTING');const delivery=deliverySchema.parse(a.delivery);
          if(delivery.contractHash!==t.approval!.hash || delivery.agentId!==t.execution?.agentId || delivery.sessionId!==t.execution?.sessionId)throw new RouterError('DELIVERY_BINDING_MISMATCH');
          if(new Set(delivery.tests.map(x=>x.id)).size!==delivery.tests.length)throw new RouterError('DUPLICATE_TEST');
          if(contract.haes && (!candidate || delivery.tests.some(check=>check.candidateDigest!==candidate?.candidateDigest)))throw new RouterError('CHECK_CANDIDATE_MISMATCH');
          if(contract.haes) {
            if(!delivery.documentationGate)throw new RouterError('DOCUMENTATION_GATE_REQUIRED');
            if(delivery.documentationGate.changedPaths.some(path=>!candidate!.changedFiles.includes(path)))throw new RouterError('DOCUMENTATION_PATH_OUTSIDE_CANDIDATE');
          }
          t.deliveries.push({...delivery,id:randomUUID(),...(candidate?{candidate}:{})});t.state='TECHNICAL_REVIEW';break;
        }
        case 'record_review': {
          const c=approved(t);requireState(t,'TECHNICAL_REVIEW');const review=reviewSchema.parse(a.review);const delivery=t.deliveries.at(-1)!;
          if(review.deliveryId!==delivery.id || review.candidateDigest!==delivery.candidateDigest)throw new RouterError('STALE_REVIEW');
          const reviewer=t.specialists.find(s=>s.agentId===review.reviewerAgentId && s.sessionId===review.reviewerSessionId && ['reviewer','security_reviewer','architecture_reviewer','project_specialist'].includes(s.role));
          const primary=t.evaluator?.agentId===review.reviewerAgentId && t.evaluator?.sessionId===review.reviewerSessionId;
          if((!reviewer && !primary) || review.reviewerAgentId===delivery.agentId || review.reviewerSessionId===delivery.sessionId)throw new RouterError('INDEPENDENCE_REQUIRED');
          const criterionIds=c.criteria.map(x=>x.id).sort();const actual=review.criteria.map(x=>x.criterionId).sort();
          if(JSON.stringify(criterionIds)!==JSON.stringify(actual))throw new RouterError('CRITERIA_MISMATCH');
          const failedTests=c.requiredTests.filter(test=>!delivery.tests.some(x=>x.id===test && x.result==='passed' && x.exitCode===0));
          const allTests=[...delivery.tests,...review.checks];
          if(new Set(review.checks.map(x=>x.id)).size!==review.checks.length)throw new RouterError('DUPLICATE_TEST');
          if(c.haes && review.checks.some(check=>check.candidateDigest!==delivery.candidateDigest))throw new RouterError('CHECK_CANDIDATE_MISMATCH');
          const obligations=c.requiredValidation.flatMap((value,i)=>{
            if(typeof value==='string' && !c.haes)return []; // Historical text did not define an executable obligation.
            return [typeof value==='string'?{id:`validation_${i+1}`,by:'primary'}:value];
          });
          const unmetValidation=obligations.filter(v=>(v.by==='lead' || primary) && !(v.by==='lead'?delivery.tests:review.checks).some(x=>x.id===v.id && x.result==='passed' && x.exitCode===0));
          const docs=c.haes && primary?documentationProblems(delivery.documentationGate,review.documentationGate):[];
          const problems=[...review.blockers,...delivery.unresolved,...docs,
            ...failedTests.map(test=>`Required test ${test} has no successful delivery result.`),
            ...unmetValidation.map(v=>`Required validation ${v.id} has no successful ${v.by} result.`),
            ...allTests.filter(x=>x.result!=='passed' || x.exitCode!==0).map(x=>`Verification ${x.id} is not successful.`),
            ...review.criteria.filter(x=>x.result!=='passed').map(x=>`Criterion ${x.criterionId} requires correction or verification.`),
            ...review.invariantChecks.filter(x=>!x.passed).map(x=>`Invariant ${x.name} failed.`),
            ...(!review.scopeCheck.passed?['Scope check failed.']:[]),
          ];
          const rec=this.recommendTask(t,c);
          // Every required role must contribute an independent accepted review of this exact delivery.
          const allReviews=[...t.reviews, {...review,id:'',primary,reviewerRosterId:reviewer?.rosterId}].filter(r=>r.deliveryId===delivery.id && r.verdict==='accepted');
          const completedRosterIds=allReviews.map(r=>r.reviewerRosterId);
          const missingRoles=rec.requiredReviews.filter(r=>!r.specialistId || !completedRosterIds.includes(r.specialistId));
          if(review.verdict==='accepted' && problems.length)throw new RouterError('ACCEPTANCE_BLOCKED',problems.join(' '));
          if(primary && review.verdict==='accepted' && missingRoles.length)throw new RouterError('REQUIRED_REVIEWS_PENDING');
          if(review.verdict==='rejected' && (!review.correctiveActions.length || (!docs.length && !review.blockers.length && !review.criteria.some(c=>c.result!=='passed'))))throw new RouterError('ACTIONABLE_REJECTION_REQUIRED');
          t.reviews.push({...review,id:randomUUID(),primary,...(reviewer?.rosterId?{reviewerRosterId:reviewer.rosterId}:{})});
          if(review.verdict==='rejected') {
            t.failures++;t.blockers=[...problems,...review.correctiveActions];
            if(!t.blockers.length)t.blockers=['Reviewer rejected candidate; provide precise corrective actions.'];
            t.state=t.failures>=t.failureLimit?'BLOCKED':'REJECTED_FOR_CORRECTION';
            result={correctivePrompt:`Continue in orchestrator session ${t.execution!.sessionId}; preserve approved contract ${t.approval!.hash}. Correct: ${t.blockers.join(' ')}. Submit a new delivery digest and obtain a new independent review.`,orchestratorSessionId:t.execution!.sessionId};
          } else if(primary) {t.state='TECHNICALLY_ACCEPTED';t.blockers=[];} else {t.blockers=[...missingRoles.map(r=>`Awaiting required ${r.requiredRole} review.`),'Awaiting independent primary evaluator review.'];}
          break;
        }
        case 'request_human_review': approved(t);requireState(t,'TECHNICALLY_ACCEPTED');t.state='AWAITING_HUMAN_REVIEW';break;
        case 'record_human_decision': {
          approved(t);requireState(t,'AWAITING_HUMAN_REVIEW');
          const last=t.deliveries.at(-1)!;
          if(a.approvalPhrase!==humanPhrase(t,a.decision) || a.candidateDigest!==last.candidateDigest)throw new RouterError('EXACT_HUMAN_DECISION_REQUIRED');
          t.humanDecision={decision:a.decision,deliveryId:last.id,candidateDigest:last.candidateDigest,userMessageRef:a.userMessageRef,recordedAt:new Date().toISOString(),...(observed?{observed}:{})};
          t.state=a.decision==='accepted'?'HUMAN_ACCEPTED':'HUMAN_REJECTED';break;
        }
        case 'record_natural_human_decision': {
          approved(t);requireState(t,'AWAITING_HUMAN_REVIEW');
          t.humanDecision={kind:'natural',decision:a.decision,deliveryId:a.deliveryId,candidateDigest:a.candidateDigest,
            recordedAt:new Date().toISOString(),observed:natural!.observed,invitation:natural!.predecessor!};
          t.state=a.decision==='accepted'?'HUMAN_ACCEPTED':'HUMAN_REJECTED';break;
        }
        case 'submit_plan': {
          const c=approved(t);requireState(t,'IMPLEMENTING','REJECTED_FOR_CORRECTION');
          if(t.plan?.some(unit=>unit.execution_status==='running'))throw new RouterError('PLAN_HAS_RUNNING_UNITS');
          if(t.plan && t.state!=='REJECTED_FOR_CORRECTION')throw new RouterError('PLAN_EXISTS');
          if(a.units.some((u:z.infer<typeof workUnitSchema>)=>u.execution_status!=='pending' || !available(this.catalog,u.assigned_model,u.reasoning_effort)))throw new RouterError('INVALID_PLAN_UNIT');
          if(!c.haes)throw new RouterError('HAES_SCOPE_REQUIRED');
          try {result={planAnalysis:analyzePlan(a.units)};}
          catch(error) {throw new RouterError(error instanceof Error?error.message.split(':')[0]??'INVALID_PLAN':'INVALID_PLAN');}
          t.plan=a.units;t.unitAttempts={};break;
        }
        case 'update_plan_unit': {
          approved(t);requireState(t,'IMPLEMENTING');
          const unit=t.plan?.find(item=>item.task_id===a.unitId);
          if(!unit)throw new RouterError('PLAN_UNIT_NOT_FOUND');
          const prior=unit.execution_status;
          if(prior===a.status)break;
          if(a.status==='running' && !analyzePlan(t.plan!).ready.includes(unit.task_id))throw new RouterError('PLAN_DEPENDENCIES_PENDING');
          if(a.status==='running') {
            const attempts=t.unitAttempts??={};
            const count=Object.hasOwn(attempts,unit.task_id)?attempts[unit.task_id]!:0;
            if(count>=3)throw new RouterError('PLAN_RETRY_LIMIT');
            attempts[unit.task_id]=count+1;
          }
          if(['completed','failed'].includes(a.status) && prior!=='running')throw new RouterError('INVALID_PLAN_TRANSITION');
          if(a.status==='blocked' && !['pending','running'].includes(prior))throw new RouterError('INVALID_PLAN_TRANSITION');
          if(a.status==='pending' && !['failed','blocked'].includes(prior))throw new RouterError('INVALID_PLAN_TRANSITION');
          unit.execution_status=a.status;
          result={planAnalysis:analyzePlan(t.plan!)};break;
        }
        default:throw new RouterError('UNKNOWN_TOOL');
      }
      event(t,name);this.telemetry(t,name);result={...this.view(t),...result};return db;
    });
    return {ok:true,revision:committed.revision,...result,limitations};
  }
  private setDraft(t:Task,c:Contract) {
    if(t.haesRequired && !c.haes)throw new RouterError('HAES_SCOPE_REQUIRED');
    if(c.haes && !isAbsolute(c.haes.worktree))throw new RouterError('ABSOLUTE_WORKTREE_REQUIRED');
    t.contract=c;t.blockers=c.assumptions.filter(x=>!x.resolved && x.significant).map(x=>x.text);t.state=t.blockers.length?'CLARIFYING':'AWAITING_SCOPE_APPROVAL';
  }
  private view(t:Task) {
    const awaiting=t.state==='AWAITING_HUMAN_REVIEW';
    return {taskId:t.id,state:t.state,contractHash:t.contract?digest(t.contract):null,approvalPhrase:t.contract?`APPROVE SCOPE ${t.id} v${t.contract.version} ${digest(t.contract)}`:null,...(awaiting?{humanAcceptancePhrase:humanPhrase(t,'accepted'),humanRejectionPhrase:humanPhrase(t,'rejected')}:{ }),task:t};
  }
  private recommendTask(t:Task,contract:Contract) {
    const classification=t.classification;
    const hints=classification && 'hints' in classification ? classification.hints : undefined;
    const predicates=classification?.source==='live_decisions' ? classification.predicates : undefined;
    return recommend(contract,this.catalog,hints,predicates,t.execution);
  }
  private validateExecution(e:z.infer<typeof executionSchema>) {if(!withinRoutingLimit(e,this.catalog) || !available(this.catalog,e.model,e.effort))throw new RouterError('MODEL_UNAVAILABLE');}
  private async worktreeCall(name:string,a:any) {
    const now=()=>new Date().toISOString();
    const current=await this.store.read();
    const t=getTask(current.data,a.taskId);
    if(name==='worktree_status')return {ok:true,revision:current.revision,worktrees:t.worktrees??[]};
    const c=approved(t);
    if(!c.haes || !this.options.codexHome)throw new RouterError('WORKTREE_MANAGEMENT_UNAVAILABLE');
    const root=this.options.worktreeRoot??(process.platform==='win32' && existsSync('D:/')
      ?resolve('D:/Codex-HAES-worktrees'):join(this.options.codexHome,'task-router','worktrees'));
    const readRecord=(task:Task)=>task.worktrees?.find(record=>record.id===a.worktreeId);
    if(name==='worktree_allocate') {
      requireState(t,'IMPLEMENTING','REJECTED_FOR_CORRECTION');
      const owner=[t.execution,...t.specialists].find(entry=>entry?.agentId===a.agentId);
      const nativeOwnerId=nativeId(owner?.nativeAgentRef);
      if(!nativeOwnerId)throw new RouterError('WORKTREE_NATIVE_OWNER_REQUIRED');
      if(!readRecord(t)) {
        const repo=repoIdentity(c.haes.worktree);
        await this.store.transact(current.revision,db=>{
          const task=getTask(db,a.taskId);
          const token=randomUUID();
          (task.worktrees??=[]).push({id:a.worktreeId,path:join(root,token),...repo,
            baseCommit:c.haes!.baseRevision,branch:null,taskId:task.id,contractHash:task.approval!.hash,
            contractVersion:c.version,agentId:a.agentId,nativeOwnerId,createdAt:now(),
            ...(a.artifactArea?{artifactPath:join(root,`artifacts-${token}`)}:{}),cleanup:'allocating',integration:'pending'});
          return db;
        });
      }
      const allocated=await this.store.transact(undefined,db=>{
        const task=getTask(db,a.taskId);
        requireState(task,'IMPLEMENTING','REJECTED_FOR_CORRECTION');
        const record=readRecord(task);
        if(!record || record.agentId!==a.agentId || record.nativeOwnerId!==nativeOwnerId || Boolean(record.artifactPath)!==a.artifactArea)throw new RouterError('WORKTREE_OWNER_CONFLICT');
        if(record.cleanup==='allocating')Object.assign(record,createManagedCheckout(record,root));
        else if(record.cleanup!=='open')throw new RouterError('WORKTREE_LEASE_CLOSED');
        return db;
      });
      return {ok:true,revision:allocated.revision,worktree:readRecord(getTask(allocated.data,a.taskId))};
    }
    if(name==='worktree_seal') {
      const record=readRecord(t);
      if(!record || record.cleanup==='allocating')throw new RouterError('WORKTREE_NOT_ALLOCATED');
      if(record.cleanup!=='open')return {ok:true,revision:current.revision,worktree:record};
      const sealed=await this.store.transact(current.revision,db=>{
        const worktree=readRecord(getTask(db,a.taskId))!;
        worktree.cleanup='sealed';worktree.sealedAt=now();
        return db;
      });
      return {ok:true,revision:sealed.revision,worktree:readRecord(getTask(sealed.data,a.taskId))};
    }
    const records=t.worktrees??[];
    if(!records.length)return {ok:true,worktrees:[]};
    const repo=repoIdentity(c.haes.worktree);
    if(records.some(record=>record.commonDir!==repo.commonDir))throw new RouterError('WORKTREE_REPOSITORY_CHANGED');
    if(a.mode==='apply' && !a.publication && records.some(record=>record.cleanup==='sealed') && !records.some(record=>record.publication))throw new RouterError('WORKTREE_PUBLICATION_REQUIRED');
    const proofs=new Map<string,Publication>();
    const outcome=[];
    for(const record of records) {
      const request=a.publication??record.publication;
      let proof:Publication|undefined;
      if(request && record.cleanup!=='removed') {
        const key=JSON.stringify([request.remote,request.ref,request.commit]);
        proof=proofs.get(key);
        if(!proof) {
          try {
            proof=verifyPublication(repo.repoRoot,{remote:request.remote,ref:request.ref,commit:request.commit});
            proofs.set(key,proof);
          } catch {
            outcome.push({id:record.id,path:record.path,cleanup:record.cleanup,
              classification:'UNKNOWN',reason:'remote_publication_unverified'});
            continue;
          }
        }
      }
      if(a.mode==='apply' && proof && record.cleanup!=='removed' &&
         (!record.publication || record.publication.remote!==proof.remote || record.publication.ref!==proof.ref ||
          record.publication.commit!==proof.commit || record.publication.remoteTip!==proof.remoteTip)) {
        // Recheck the checkout before assigning a publication to it. Persist this even
        // if an open lease prevents deletion so a later recovery needs no push.
        const snapshot=missingPath(record.path)?null:inspectGitWorktree(repo.repoRoot,record.path,{trustedRef:proof.remoteTip,runner:safeGit});
        if(snapshot?.integrated===true && snapshot.gitDir===record.gitDir && directoryId(record.path)===record.directoryIdentity) {
          await this.store.transact(undefined,db=>{
            const live=getTask(db,a.taskId).worktrees!.find(entry=>entry.id===record.id)!;
            if(live.cleanup!=='removed') {live.publication=proof;live.integration='included_in_published_tip';}
            return db;
          });
        }
      }
      const observe=()=>this.checkManagedWorktree(record,root,proof);
      const report=record.cleanup==='removed'?{classification:'SAFE_TO_REMOVE' as const,reason:'already_removed'}:observe();
      if(a.mode!=='apply' || record.cleanup==='removed' || report.classification!=='SAFE_TO_REMOVE') {
        outcome.push({id:record.id,path:record.path,cleanup:record.cleanup,...report});
        continue;
      }
      await this.store.transact(undefined,db=>{
        const live=getTask(db,a.taskId).worktrees?.find(entry=>entry.id===record.id);
        if(!live || !['sealed','removing'].includes(live.cleanup))throw new RouterError('WORKTREE_CLEANUP_STATE_CHANGED');
        live.cleanup='removing';live.publication=proof;live.integration='included_in_published_tip';
        return db;
      });
      const applied=await this.store.transact(undefined,db=>{
        const live=getTask(db,a.taskId).worktrees!.find(entry=>entry.id===record.id)!;
        if(live.cleanup==='removed')return db;
        assertPublicationEndpoint(repo.repoRoot,proof!);
        const check=this.checkManagedWorktree(live,root,proof);
        if(check.classification!=='SAFE_TO_REMOVE')return db;
        if(check.snapshot) {
          retainIntegration(repo.repoRoot,proof!.remoteTip);
          const result=removeGitWorktreeIfUnchanged(repo.repoRoot,check.snapshot,proof!.remoteTip,safeGit);
          if(!result.removed)return db;
        } else if(listGitWorktrees(repo.repoRoot,safeGit).some(entry=>resolve(entry.path).toLowerCase()===resolve(live.path).toLowerCase())) {
          if(!live.gitDir || !eligiblePrune(repo.repoRoot,[{path:live.path,gitDir:live.gitDir}]))return db;
        }
        if(!missingPath(live.path) || listGitWorktrees(repo.repoRoot,safeGit).some(entry=>resolve(entry.path).toLowerCase()===resolve(live.path).toLowerCase()))throw new RouterError('WORKTREE_REMOVAL_UNVERIFIED');
        if(live.artifactPath && live.artifactIdentity)removeScratchArea(root,live.artifactPath,live.artifactIdentity);
        live.cleanup='removed';live.removedAt=now();
        return db;
      });
      const live=getTask(applied.data,a.taskId).worktrees!.find(entry=>entry.id===record.id)!;
      outcome.push({id:live.id,path:live.path,cleanup:live.cleanup,...report,
        ...(live.cleanup!=='removed'?{classification:'UNKNOWN',reason:'cleanup_pending_recheck'}:{})});
    }
    // Candidate snapshots contain file paths and status internals; return only compact decision facts.
    return {ok:true,worktrees:outcome.map(({snapshot:_snapshot,...result}:any)=>result)};
  }
  private checkManagedWorktree(record:ManagedWorktree,root:string,proof:Publication|undefined):{
    classification:WorktreeClassification;reason:string;snapshot?:ReturnType<typeof inspectGitWorktree>;
    logicalBytes?:number|null;allocatedBytes?:number|null;
  } {
    const keep=(classification:WorktreeClassification,reason:string)=>({classification,reason});
    if(!['sealed','removing'].includes(record.cleanup) || !record.sealedAt)return keep('ACTIVE','lease_open_or_allocation_pending');
    try {
      directChild(root,record.path);
      const gone=missingPath(record.path);
      const snapshot=gone?undefined:inspectGitWorktree(record.repoRoot,record.path,{trustedRef:proof?.remoteTip,runner:safeGit});
      if(gone && (record.cleanup!=='removing' || record.integration!=='included_in_published_tip'))return keep('UNKNOWN','worktree_missing_without_cleanup_intent');
      if(snapshot && (!snapshot.registered || snapshot.isMain || snapshot.locked || snapshot.prunable || snapshot.junctionOrSymlink
        || snapshot.gitDir!==record.gitDir || snapshot.commonDir!==record.commonDir || snapshot.branch!==record.branch
        || directoryId(record.path)!==record.directoryIdentity))return keep('UNKNOWN','checkout_identity_changed_or_protected');
      if(snapshot && Object.values(snapshot.dirty).some(Boolean))return keep('DIRTY_WORKTREE','checkout_contains_local_content');
      if(!proof)return keep('UNKNOWN','publication_proof_missing');
      if(snapshot && snapshot.integrated!==true)return keep('UNPUBLISHED_WORK','checkout_commits_not_backed_by_publication');
      const observer=this.options.observeWorktreeOwner??observeWorktreeActivity;
      const activity:Activity=observer(this.options.codexHome!,record.path,record.nativeOwnerId);
      if(activity!=='CLEAR')return keep(activity==='ACTIVE'?'ACTIVE':'UNKNOWN','native_owner_or_workspace_activity');
      const probe=this.options.observeOpenFiles??checkOsOpenFiles;
      const os=gone?{activity:'CLEAR' as const,logicalBytes:null,allocatedBytes:null}:probe(record.path,osProbe);
      if(os.activity!=='CLEAR')return keep(os.activity==='ACTIVE'?'ACTIVE':'UNKNOWN','os_usage_or_special_files');
      if(record.artifactPath && !missingPath(record.artifactPath)) {
        directChild(root,record.artifactPath);
        if(directoryId(record.artifactPath)!==record.artifactIdentity)return keep('UNKNOWN','scratch_identity_changed');
        const scratch=probe(record.artifactPath,osProbe);
        if(scratch.activity!=='CLEAR')return keep(scratch.activity==='ACTIVE'?'ACTIVE':'UNKNOWN','scratch_usage_or_special_files');
      }
      return {classification:'SAFE_TO_REMOVE',reason:gone?'resume_cleanup':'verified',...(snapshot?{snapshot}:{}),
        logicalBytes:os.logicalBytes,allocatedBytes:os.allocatedBytes};
    } catch {return keep('UNKNOWN','verification_unavailable');}
  }
  private telemetry(t:Task, action:string) {
    const spec=attestations.get(action);
    if(!spec || !t.contract?.haes)return;
    const last=t.deliveries.at(-1);
    const record=telemetrySchema.parse({format:1,at:new Date().toISOString(),
      event:action==='record_review' && t.state==='TECHNICALLY_ACCEPTED'?'technical_acceptance':spec.event,
      source:spec.source,taskId:t.id,contractVersion:t.contract.version,
      ...(last?{candidateDigest:last.candidateDigest}:{}),
      ...(action==='candidate_invalidated'?{failureCategory:'candidate_drift'}:{}),
    });
    (t.telemetry??=[]).push(record);
  }
  private requireReservation(db:DB,t:Task,e:z.infer<typeof executionSchema>) {
    const active=db.reservations?.find(r=>r.taskId===t.id && r.agentId===e.agentId && r.phase==='registered');
    if(!active || active.nativeRef!==e.nativeAgentRef || active.parentAgentId!==e.parentAgentId)throw new RouterError('NATIVE_RESERVATION_REQUIRED');
    const thread=this.options.codexHome && e.nativeAgentRef ? observedNativeThread(this.options.codexHome,e.nativeAgentRef) : undefined;
    if(thread && (thread.model && thread.model!==e.model || thread.reasoning_effort && thread.reasoning_effort!==e.effort))throw new RouterError('OBSERVED_BINDING_MISMATCH');
  }
  private noteLeadClosed(t:Task) {
    if(['ROUTING','IMPLEMENTING','TECHNICAL_REVIEW','REJECTED_FOR_CORRECTION'].includes(t.state)) {
      t.state='BLOCKED';
      t.blockers=['The native Engineering Lead closed before technical acceptance. Same-session correction is unavailable.'];
    }
  }
  private lifecycle(db:DB,t:Task,name:string,a:any) {
    const records=db.reservations??[];
    const current=records.find(r=>r.id===a.reservationId);
    const now=new Date().toISOString();
    if((current && current.taskId!==t.id) || (!current && name!=='reserve_capacity'))throw new RouterError('RESERVATION_NOT_FOUND');
    try {
      switch(name) {
        case 'reserve_capacity': {
          requireState(t,'ROUTING','IMPLEMENTING','TECHNICAL_REVIEW','REJECTED_FOR_CORRECTION');
          if(a.parentAgentId && (!this.catalog.runtime.nestedSupportVerified || t.execution?.agentId!==a.parentAgentId))throw new RouterError('NESTED_DEPTH_UNVERIFIED');
          db.reservations=reserveCapacity(records,{id:a.reservationId,taskId:t.id,agentId:a.agentId,...(a.parentAgentId?{parentAgentId:a.parentAgentId}:{}),at:now},this.catalog.runtime.maxConcurrentAgents,legacyActive(db).length);break;
        }
        case 'mark_spawn_attempt':
          db.reservations=markSpawnAttempt(records,a.reservationId,now);break;
        case 'bind_reservation':
          if(current?.phase==='reserved')throw new RouterError('SPAWN_ATTEMPT_REQUIRED');
          db.reservations=registerNative(records,a.reservationId,a.observation);break;
        case 'heartbeat_reservation':
          db.reservations=heartbeatReservation(records,a.reservationId,now);break;
        case 'reconcile_reservation': {
          if(current?.phase==='released')break;
          const observation={...a.observation};
          if(observation.status==='running' && !current?.nativeRef)throw new RouterError('NATIVE_REFERENCE_REQUIRED');
          if(observation.slotReleased && this.options.codexHome) {
            const evidenceRef=current?.nativeRef && observation.observerThreadId
              ? observeNativeClose(this.options.codexHome,observation.observerThreadId,current.nativeRef):undefined;
            if(!evidenceRef)throw new RouterError('NATIVE_CLOSE_NOT_OBSERVED');
            observation.source='runtime_observed';
            observation.evidenceRef=evidenceRef;
          }
          db.reservations=reconcileReservation(records,a.reservationId,observation);
          const next=db.reservations.find(r=>r.id===a.reservationId)!;
          if(next.phase==='released' && next.agentId===t.execution?.agentId) {t.executionReleased=true;this.noteLeadClosed(t);}
          break;
        }
        case 'cancel_unspawned':
          db.reservations=cancelUnspawned(records,a.reservationId,now,a.evidenceRef);break;
      }
    } catch(error) {throw new RouterError(error instanceof Error?error.message.split(':')[0]??'RESERVATION_FAILED':'RESERVATION_FAILED');}
    return {taskId:t.id,reservation:db.reservations!.find(r=>r.id===a.reservationId),
      ...(name==='mark_spawn_attempt'?{spawnAllowed:current?.phase==='reserved'}:{})};
  }
  private checkSlots(db:DB,execution:z.infer<typeof executionSchema>) {
    const active=legacyActive(db);
    if(active.some(e=>e.agentId===execution.agentId || e.sessionId===execution.sessionId || e.nativeAgentRef && e.nativeAgentRef===execution.nativeAgentRef))throw new RouterError('AGENT_ALREADY_ACTIVE');
    const held=db.reservations?.filter(r=>r.phase!=='released')??[];
    if(held.some(r=>r.agentId===execution.agentId || execution.nativeAgentRef && r.nativeRef===execution.nativeAgentRef))throw new RouterError('AGENT_ALREADY_ACTIVE');
    if(active.length+held.length>=this.catalog.runtime.maxConcurrentAgents)throw new RouterError('AGENT_BUDGET_EXCEEDED');
  }
}
