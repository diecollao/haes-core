import { z } from 'zod';

export const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/);
export const modelId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/);
export const shortText = z.string().trim().min(1).max(2000);
export const ref = z.string().trim().min(1).max(300).refine(v => !/[\r\n\u0000]/.test(v), 'reference must be one line');
export const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const revision = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const effort = z.enum(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
export const risk = z.enum(['low', 'medium', 'high', 'critical']);
export const domain = z.enum(['general', 'frontend', 'backend', 'research', 'distributed', 'architecture', 'concurrency', 'security', 'data', 'money', 'unknown']);
export const complexity = z.enum(['trivial', 'standard', 'complex', 'critical', 'unknown']);
export const role = z.enum(['orchestrator', 'worker', 'explorer', 'docs_researcher', 'reviewer', 'security_reviewer', 'architecture_reviewer', 'project_specialist']);
export const binding = z.object({ model: modelId, effort }).strict();
export const haesRolePolicySchema = z.object({
  lead: binding,
  escalation: binding.optional(),
}).strict().superRefine((policy, ctx) => {
  if (policy.escalation && ['low','medium','high','xhigh','max','ultra'].indexOf(policy.escalation.effort)
      < ['low','medium','high','xhigh','max','ultra'].indexOf(policy.lead.effort)) {
    ctx.addIssue({code:'custom',message:'escalation effort must be at least the Lead effort'});
  }
});
export const specialistSchema = z.object({ id, role, model: modelId.optional(), effort: effort.optional(), fixedBinding: z.boolean().default(false), project: id.optional() }).strict();
export const catalogSchema = z.object({
  observedAt: ref.optional(), source: ref.optional(),
  models: z.array(z.object({ id: modelId, efforts: z.array(effort).min(1).max(6) }).strict()).min(1).max(30),
  specialists: z.array(specialistSchema).max(40),
  haesRolePolicy: haesRolePolicySchema.optional(),
  projectReviewPolicies: z.array(z.object({project:id,domain:z.array(domain).min(1).max(11),specialistIds:z.array(id).min(1).max(15)}).strict()).max(100).default([]),
  runtime: z.object({ maxConcurrentAgents: z.number().int().min(1).max(6), nestedSupportVerified: z.boolean(), primaryModel: modelId.optional(), primaryEffort: effort.optional() }).strict(),
}).strict().superRefine((c, ctx) => {
  if (new Set(c.models.map(m => m.id)).size !== c.models.length || new Set(c.specialists.map(s => s.id)).size !== c.specialists.length) ctx.addIssue({code:'custom', message:'catalog IDs must be unique'});
  for (const s of c.specialists) {
    if (s.fixedBinding && (!s.model || !s.effort)) ctx.addIssue({code:'custom',message:'fixed bindings require model and effort'});
    if (s.model && !c.models.some(m => m.id === s.model && (!s.effort || m.efforts.includes(s.effort)))) ctx.addIssue({code:'custom',message:'specialist binding unavailable'});
  }
  if (c.haesRolePolicy) for (const b of [c.haesRolePolicy.lead,c.haesRolePolicy.escalation].filter(Boolean)) {
    if (!c.models.some(m => m.id === b!.model && m.efforts.includes(b!.effort)))
      ctx.addIssue({code:'custom',message:'HAES role binding unavailable in catalog'});
  }
  for (const policy of c.projectReviewPolicies) for (const specialistId of policy.specialistIds) {
    const specialist=c.specialists.find(s=>s.id===specialistId);
    if (!specialist || (specialist.project && specialist.project!==policy.project))
      ctx.addIssue({code:'custom',message:'project review policy references an unavailable specialist'});
  }
});
export type Catalog = z.infer<typeof catalogSchema>;
const routingSignals = z.object({
  workType: z.enum(['bounded_research', 'visual', 'implementation']),
  reasoningDepth: z.enum(['direct', 'standard', 'deep', 'exceptional']),
}).strict();
export const contractSchema = z.object({
  version: z.number().int().min(1).max(1000), objective: shortText, project:id.optional(),
  expectedBehavior: shortText.optional(), constraints:z.array(shortText).max(30).default([]),
  deliverables:z.array(shortText).max(30).default([]), complexitySignals:z.array(shortText).max(30).default([]),
  businessRisk:shortText.optional(), technicalRisk:shortText.optional(),
  requiredValidation:z.array(z.union([shortText,z.object({id,description:shortText,by:z.enum(['lead','primary'])}).strict()])).max(30).default([]), independentWorkstreams:z.array(shortText).max(10).default([]),
  scope: z.object({ in: z.array(shortText).min(1).max(30), out: z.array(shortText).max(30) }).strict(),
  criteria: z.array(z.object({ id, description: shortText }).strict()).min(1).max(30),
  assumptions: z.array(z.object({ text: shortText, resolved: z.boolean(), significant: z.boolean().default(true) }).strict()).max(30),
  risk, complexity, domain,
  routingSignals: routingSignals.optional(),
  haes: z.object({worktree:ref,baseRevision:revision,adoptionBaselineDigest:hash.optional()}).strict().optional(),
  requiredTests: z.array(id).max(30), requiredReviews: z.array(id).max(10),
  override: binding.optional(),
}).strict().superRefine((c, ctx) => {
  const validationIds=c.requiredValidation.map((v,i)=>typeof v==='string'?`validation_${i+1}`:v.id);
  for (const values of [c.criteria.map(v=>v.id), c.requiredTests, c.requiredReviews, validationIds]) if (new Set(values).size !== values.length) ctx.addIssue({code:'custom',message:'contract IDs must be unique'});
});
export type Contract = z.infer<typeof contractSchema>;
export const states = ['DRAFT','CLARIFYING','AWAITING_SCOPE_APPROVAL','APPROVED_FOR_IMPLEMENTATION','ROUTING','IMPLEMENTING','TECHNICAL_REVIEW','REJECTED_FOR_CORRECTION','TECHNICALLY_ACCEPTED','AWAITING_HUMAN_REVIEW','HUMAN_ACCEPTED','HUMAN_REJECTED','BLOCKED'] as const;
export const executionSchema = z.object({
  agentId: id, sessionId: id, nativeAgentRef: ref.optional(), rosterId:id.optional(), role, model: modelId, effort,
  parentAgentId: id.optional(), nativeExecutionObserved: z.boolean(), evidenceRef: ref,
}).strict();
export type Execution = z.infer<typeof executionSchema>;
export const evaluatorSchema=z.object({agentId:id,sessionId:id,nativeAgentRef:ref.optional(),model:modelId,effort,evidenceRef:ref}).strict();
export const checkSchema = z.object({ id, result: z.enum(['passed','failed','not_run']), exitCode: z.number().int().min(-1).max(255).nullable(), evidenceRef: ref, candidateDigest:hash.optional() }).strict();
export const candidateIdentitySchema=z.object({
  algorithm:z.literal('sha256-git-worktree-v2'),worktree:ref,baseRevision:revision,headRevision:revision,
  candidateDigest:hash,changedFiles:z.array(ref).max(100),
}).strict();
export const documentationGateSchema = z.object({
  outcome: z.enum(['UPDATED','NOT_REQUIRED','BLOCKED']),
  justification: shortText,
  changedPaths: z.array(ref).max(100),
  evidenceRefs: z.array(ref).min(1).max(20),
}).strict().superRefine((gate, context) => {
  if (gate.outcome==='UPDATED' && !gate.changedPaths.length) {
    context.addIssue({code:'custom',message:'UPDATED documentation requires changed paths'});
  }
  if (gate.outcome==='NOT_REQUIRED' && gate.changedPaths.length) {
    context.addIssue({code:'custom',message:'NOT_REQUIRED documentation cannot include changed paths'});
  }
  if (new Set(gate.changedPaths).size!==gate.changedPaths.length) {
    context.addIssue({code:'custom',message:'Documentation paths must be unique'});
  }
});
export type DocumentationGate = z.infer<typeof documentationGateSchema>;
export const deliverySchema = z.object({
  contractHash: z.string().regex(/^[a-f0-9]{64}$/), agentId: id, sessionId: id,
  candidateDigest: z.string().regex(/^[a-f0-9]{64}$/),
  summary:shortText, files: z.array(ref).min(1).max(100), architecture: shortText, tests: z.array(checkSchema).max(30),
  limitations: z.array(shortText).max(30), security: shortText, concurrency: shortText,
  documentation: shortText, documentationGate: documentationGateSchema.optional(),
  unresolved: z.array(shortText).max(30), evidenceRefs: z.array(ref).min(1).max(50),
}).strict();
export const reviewSchema = z.object({
  deliveryId: id, candidateDigest: z.string().regex(/^[a-f0-9]{64}$/), reviewerAgentId: id, reviewerSessionId: id,
  verdict: z.enum(['accepted','rejected']),
  criteria: z.array(z.object({ criterionId: id, result: z.enum(['passed','failed','unverified']), evidenceRef: ref, verification: shortText }).strict()).min(1).max(30),
  checks: z.array(checkSchema).max(30), blockers: z.array(shortText).max(30),
  invariantChecks: z.array(z.object({ name: shortText, passed: z.boolean(), evidenceRef: ref }).strict()).min(1).max(30),
  scopeCheck: z.object({ passed: z.boolean(), evidenceRef: ref }).strict(),
  documentationGate: documentationGateSchema.optional(),
  correctiveActions: z.array(shortText).max(30),
}).strict();
export const decisionHintsSchema = z.object({ risk, complexity, domain, confidence: z.number().min(0).max(1) }).strict();
export type DecisionHints = z.infer<typeof decisionHintsSchema>;
