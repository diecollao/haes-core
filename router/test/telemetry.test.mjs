import test from 'node:test';
import assert from 'node:assert/strict';
import { telemetryEvent } from '../dist/telemetry.js';

test('telemetry retains zero, null and absent metrics distinctly', () => {
  const result = telemetryEvent('complete', 'controlled_runner', { outputTokens: 0, inputTokens: null, cachedInputTokens: undefined });
  assert.equal(result.outputTokens, 0);
  assert.equal(result.inputTokens, null);
  assert.equal(Object.hasOwn(result, 'cachedInputTokens'), false);
});
test('telemetry excludes prompts, source, secrets and arbitrary tool payloads', () => {
  for (const key of ['prompt', 'code', 'credentials', 'arguments', 'metadata']) assert.throws(() => telemetryEvent('tool', 'caller_report', { [key]: 'synthetic-sensitive-content' }), /UNSUPPORTED_TELEMETRY_FIELD/);
  assert.throws(() => telemetryEvent('tool', 'caller_report', { taskId: 'multiline\nsecret' }), /INVALID_TELEMETRY_STRING/);
  assert.throws(() => telemetryEvent('complete', 'caller_report', { inputTokens: -1 }), /INVALID_TELEMETRY_NUMBER/);
});
