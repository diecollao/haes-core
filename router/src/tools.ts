import { z } from 'zod';
import { contractSchema, deliverySchema, executionSchema, evaluatorSchema, hash, id, ref, reviewSchema, shortText } from './schema.js';
import { dagToolSchemas, lifecycleToolSchemas } from './lifecycle-schema.js';
import { worktreeToolSchemas } from './worktree-lifecycle.js';
import { nativeMessageRefSchema } from './native-messages.js';
import { naturalScopeKind } from './natural-authorization.js';
const revision=z.number().int().min(0).optional();
const task={taskId:id,expectedRevision:revision};
export const toolSchemas = {
  ...dagToolSchemas,
  ...lifecycleToolSchemas,
  ...worktreeToolSchemas,
  create_task:z.object({taskId:id,contract:contractSchema.optional(),previousTaskId:id.optional(),failureLimit:z.number().int().min(1).max(3).default(3)}).strict(),
  submit_contract:z.object({...task,contract:contractSchema}).strict(),
  clarify:z.object({...task,notes:z.array(shortText).min(1).max(30)}).strict(),
  approve_scope:z.object({...task,contractHash:z.string().regex(/^[a-f0-9]{64}$/),approvalPhrase:shortText,userMessageRef:ref}).strict(),
  inspect_scope_authorization:z.object({taskId:id}).strict(),
  authorize_scope:z.object({...task,contractHash:hash,contractVersion:z.number().int().positive(),kind:naturalScopeKind,userMessageRef:nativeMessageRefSchema}).strict(),
  classify_task:z.object(task).strict(),
  recommend_execution:z.object(task).strict(),
  register_evaluator:z.object({...task,evaluator:evaluatorSchema}).strict(),
  register_execution:z.object({...task,execution:executionSchema}).strict(),
  register_specialist:z.object({...task,specialistId:id,execution:executionSchema}).strict(),
  release_agent:z.object({...task,agentId:id}).strict(),
  reconcile_legacy_agent:z.object({...task,agentId:id,nativeThreadId:ref,observerThreadId:ref}).strict(),
  record_delivery:z.object({...task,delivery:deliverySchema}).strict(),
  inspect_candidate:z.object(task).strict(),
  record_review:z.object({...task,review:reviewSchema}).strict(),
  routing_status:z.object({taskId:id.optional()}).strict(),
  request_human_review:z.object(task).strict(),
  record_human_decision:z.object({...task,decision:z.enum(['accepted','rejected']),candidateDigest:hash,approvalPhrase:shortText,userMessageRef:ref}).strict(),
  inspect_human_decision:z.object({taskId:id}).strict(),
  record_natural_human_decision:z.object({...task,decision:z.enum(['accepted','rejected']),candidateDigest:hash,deliveryId:id,userMessageRef:nativeMessageRefSchema}).strict(),
  update_plan_unit:z.object({...task,unitId:id,status:z.enum(['running','completed','failed','blocked','pending'])}).strict(),
};
export type ToolName=keyof typeof toolSchemas;
