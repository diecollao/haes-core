import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RouterEngine } from '../dist/engine.js';
import { catalogSchema, contractSchema } from '../dist/schema.js';
export const catalog=catalogSchema.parse({models:['gpt-6-luna','gpt-6.2-sol','gpt-6.2-astra','gpt-6.1-sol','gpt-6.1-terra','gpt-6-astra'].map(id=>({id,efforts:['low','medium','high','xhigh','max','ultra']})),specialists:[...['reviewer','security_reviewer','architecture_reviewer'].map(role=>({id:role,role,model:'gpt-6.1-sol',effort:role==='reviewer'?'medium':'high',fixedBinding:true})),{id:'worker',role:'worker'},{id:'explorer',role:'explorer'}],projectReviewPolicies:[],runtime:{maxConcurrentAgents:6,nestedSupportVerified:true,primaryModel:'gpt-6.2-sol',primaryEffort:'xhigh'}});
export const contract=(changes={})=>contractSchema.parse({version:1,objective:'Implement a bounded feature',scope:{in:['Feature module'],out:['Production deployment']},criteria:[{id:'C1',description:'Result equals the expected value'}],assumptions:[],risk:'medium',complexity:'standard',domain:'general',requiredTests:['unit'],requiredReviews:['reviewer'],...changes});
export const execution=(changes={})=>({agentId:'impl',sessionId:'impl-session',role:'orchestrator',model:'gpt-6.2-sol',effort:'medium',nativeExecutionObserved:false,evidenceRef:'reported:execution',...changes});
export const evaluator={agentId:'primary',sessionId:'primary-session',model:'gpt-6.2-sol',effort:'xhigh',evidenceRef:'reported:primary'};
export const specialist=(changes={})=>execution({agentId:'reviewer-agent',sessionId:'reviewer-session',role:'reviewer',model:'gpt-6.1-sol',...changes});
export async function fixture(t,catalogOverride=catalog) {
  const dir=await mkdtemp(join(tmpdir(),'task-router-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  return new RouterEngine(dir,catalogOverride,{liveEnabled:false,billingApproved:false});
}
export async function ready(engine,taskId='task',c=contract()) {
  const created=await engine.call('create_task',{taskId,contract:c});
  await engine.call('register_evaluator',{taskId,evaluator:{...evaluator,model:engine.catalog.runtime.primaryModel}});
  await engine.call('approve_scope',{taskId,contractHash:created.contractHash,approvalPhrase:created.approvalPhrase,userMessageRef:'user-message:explicit-approval'});
  const route=await engine.call('recommend_execution',{taskId});
  return route;
}
export async function implementing(engine,c=contract()) {
  const route=await ready(engine,'task',c);
  await engine.call('register_execution',{taskId:'task',execution:execution(route.task.recommendation.recommended)});
  await engine.call('register_specialist',{taskId:'task',specialistId:'reviewer',execution:specialist()});
  return route;
}
export async function deliver(engine,changes={}) {
  const s=await engine.call('routing_status',{taskId:'task'});
  const result=await engine.call('record_delivery',{taskId:'task',delivery:{contractHash:s.task.approval.hash,agentId:'impl',sessionId:'impl-session',candidateDigest:'a'.repeat(64),summary:'Implemented expected behavior',files:['src/feature.ts'],architecture:'Existing component boundary',tests:[{id:'unit',result:'passed',exitCode:0,evidenceRef:'test:unit-result'}],limitations:[],security:'Reviewed authorization boundary',concurrency:'No shared mutable state',documentation:'Existing docs current',unresolved:[],evidenceRefs:['test:unit-result'],...changes}});
  return result.task.deliveries.at(-1);
}
export const review=(delivery,changes={})=>({deliveryId:delivery.id,candidateDigest:delivery.candidateDigest,reviewerAgentId:'reviewer-agent',reviewerSessionId:'reviewer-session',verdict:'accepted',criteria:[{criterionId:'C1',result:'passed',evidenceRef:'review:C1',verification:'Compared expected result with observed result'}],checks:[{id:'unit',result:'passed',exitCode:0,evidenceRef:'review:unit'}],blockers:[],invariantChecks:[{name:'Scope and data integrity',passed:true,evidenceRef:'review:invariant'}],scopeCheck:{passed:true,evidenceRef:'review:scope'},correctiveActions:[],...changes});
