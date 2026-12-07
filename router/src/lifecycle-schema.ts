import { z } from 'zod';

const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/);
const reference = z.string().min(1).max(300).refine(value => !/[\r\n\u0000]/.test(value));
const timestamp = z.string().refine(value => Number.isFinite(Date.parse(value)), 'invalid timestamp');
export const lifecycleObservationSchema = z.object({
  status: z.enum(['running', 'terminal', 'not_found', 'unknown']),
  source: z.enum(['runtime_observed', 'caller_report']),
  evidenceRef: reference,
  at: timestamp,
  nativeRef: reference.optional(),
  slotReleased: z.boolean().optional(),
  observerThreadId: reference.optional(),
}).strict();
export const reservationSchema = z.object({
  id: identifier, taskId: identifier, agentId: identifier, parentAgentId: identifier.optional(),
  nativeRef: reference.optional(),
  phase: z.enum(['reserved', 'spawn_pending', 'registered', 'quarantined', 'released']),
  createdAt: timestamp, updatedAt: timestamp, heartbeatAt: timestamp.optional(),
  history: z.array(z.object({
    at: timestamp, action: reference, evidenceRef: reference.optional(),
    source: z.enum(['runtime_observed', 'caller_report']).optional(),
  }).strict()).min(1).max(500),
}).strict();
const revision = z.number().int().nonnegative().optional();
export const lifecycleToolSchemas = {
  reserve_capacity: z.object({ taskId: identifier, reservationId: identifier, agentId: identifier, parentAgentId: identifier.optional(), expectedRevision: revision }).strict(),
  mark_spawn_attempt: z.object({ taskId: identifier, reservationId: identifier, expectedRevision: revision }).strict(),
  bind_reservation: z.object({ taskId: identifier, reservationId: identifier, observation: lifecycleObservationSchema, expectedRevision: revision }).strict(),
  heartbeat_reservation: z.object({ taskId: identifier, reservationId: identifier, expectedRevision: revision }).strict(),
  reconcile_reservation: z.object({ taskId: identifier, reservationId: identifier, observation: lifecycleObservationSchema, expectedRevision: revision }).strict(),
  cancel_unspawned: z.object({ taskId: identifier, reservationId: identifier, evidenceRef: reference, expectedRevision: revision }).strict(),
};

const scopes = z.array(reference).max(100);
export const workUnitSchema = z.object({
  task_id: identifier, objective: reference, dependencies: z.array(identifier).max(100),
  owned_files: scopes, read_scope: scopes, write_scope: scopes, context_refs: scopes,
  interface_contract: z.string().min(1).max(2000), invariants: scopes,
  acceptance_criteria: scopes.min(1), verification: scopes.min(1),
  assigned_model: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/), reasoning_effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']),
  execution_status: z.enum(['pending', 'running', 'completed', 'failed', 'blocked']),
  escalation_policy: z.string().min(1).max(2000),
  estimated_duration_ms: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
}).strict();
export const dagToolSchemas = {
  submit_plan: z.object({ taskId: identifier, units: z.array(workUnitSchema).min(1).max(100), expectedRevision: revision }).strict(),
  inspect_plan: z.object({ taskId: identifier }).strict(),
};

const metric = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable().optional();
const opaque = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/).nullable().optional();
export const telemetrySchema = z.object({
  format: z.literal(1), at: timestamp,
  event: z.enum(['reserve', 'spawn_attempt', 'spawn', 'complete', 'tool', 'wait', 'retry', 'compact', 'validation', 'review', 'technical_acceptance', 'human_acceptance', 'failure', 'recovery']),
  source: z.enum(['runtime_observed', 'caller_report', 'controlled_runner']),
  taskId: opaque, contractId: opaque, threadId: opaque, turnId: opaque,
  parentThreadId: opaque, agentId: opaque, role: opaque,
  requestedModel: opaque, requestedEffort: opaque, observedModel: opaque, observedEffort: opaque,
  dagTaskId: opaque, candidateDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
  failureCategory: opaque, recoveryCategory: opaque,
  contractVersion: metric, latencyMs: metric, inputTokens: metric, cachedInputTokens: metric,
  uncachedInputTokens: metric, outputTokens: metric, waitMs: metric, retryCount: metric,
  toolCalls: metric, humanInterventions: metric,
}).strict().superRefine((event, context) => {
  if (typeof event.cachedInputTokens === 'number' && typeof event.inputTokens === 'number' && event.cachedInputTokens > event.inputTokens) context.addIssue({ code: 'custom', message: 'cached input exceeds total input' });
});
