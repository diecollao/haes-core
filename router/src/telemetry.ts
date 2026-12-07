const STRING_FIELDS = new Set(['taskId', 'contractId', 'threadId', 'turnId', 'parentThreadId', 'agentId', 'role', 'requestedModel', 'requestedEffort', 'observedModel', 'observedEffort', 'dagTaskId', 'candidateDigest', 'failureCategory', 'recoveryCategory']);
const NUMBER_FIELDS = new Set(['contractVersion', 'latencyMs', 'inputTokens', 'cachedInputTokens', 'uncachedInputTokens', 'outputTokens', 'waitMs', 'retryCount', 'toolCalls', 'humanInterventions']);
const EVENTS = new Set(['reserve', 'spawn_attempt', 'spawn', 'complete', 'tool', 'wait', 'retry', 'compact', 'validation', 'review', 'technical_acceptance', 'human_acceptance', 'failure', 'recovery']);
export interface TelemetryEvent {
  format: 1;
  at: string;
  event: string;
  source: 'runtime_observed' | 'caller_report' | 'controlled_runner';
  [key: string]: string | number | null;
}
/** An allowlist intentionally excludes prompts, code, tool arguments, and arbitrary metadata. */
export function telemetryEvent(event: string, source: TelemetryEvent['source'], fields: Record<string, unknown>, at = new Date().toISOString()): TelemetryEvent {
  if (!EVENTS.has(event) || !['runtime_observed', 'caller_report', 'controlled_runner'].includes(source) || !Number.isFinite(Date.parse(at))) throw new Error('INVALID_TELEMETRY_EVENT');
  const result: TelemetryEvent = { format: 1, at, event, source };
  for (const [key, value] of Object.entries(fields)) {
    if (!STRING_FIELDS.has(key) && !NUMBER_FIELDS.has(key)) throw new Error(`UNSUPPORTED_TELEMETRY_FIELD:${key}`);
    if (value === undefined) continue;
    if (value === null) { result[key] = null; continue; }
    if (STRING_FIELDS.has(key)) {
      if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(value)) throw new Error('INVALID_TELEMETRY_STRING');
      if (key === 'candidateDigest' && !/^[a-f0-9]{64}$/.test(value)) throw new Error('INVALID_CANDIDATE_DIGEST');
      result[key] = value;
    } else {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('INVALID_TELEMETRY_NUMBER');
      result[key] = value;
    }
  }
  if (typeof result.cachedInputTokens === 'number' && typeof result.inputTokens === 'number' && result.cachedInputTokens > result.inputTokens) throw new Error('INVALID_TOKEN_COUNTS');
  return result;
}
