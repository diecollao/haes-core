import assert from 'node:assert/strict';
import { runPilot } from '../scripts/eval/knowledge-pilot.mjs';

const result = runPilot();
assert.equal(result.nativeRuntime, false);
assert.equal(result.runs.length, 12);
for (const run of result.runs) {
  assert.deepEqual(run.missedInvariants, [], `${run.fixture}/${run.mode}: source/test oracle should verify all invariants`);
  assert.equal(run.checks.length, 4);
  assert.ok(run.docsRead >= 1);
  assert.ok(run.sourceFilesRead >= 1);
  assert.ok(run.testFilesRead >= 1);
  assert.equal(run.inputTokens, null);
  assert.equal(run.cachedInputTokens, null);
  assert.equal(run.uncachedInputTokens, null);
  assert.equal(run.latencyMs, null);
  assert.equal(run.contextCompactions, null);
}
const byKey = (fixture, mode) => result.runs.find(r => r.fixture === fixture && r.mode === mode);
assert.ok(byKey('complete', 'B').filesReadCount < byKey('complete', 'A').filesReadCount);
for (const mode of ['B','C']) {
  const incomplete=byKey('incomplete',mode);
  assert.deepEqual(incomplete.docsIncomplete, ['ttl-positive','max-bound','bounded-retry','test-boundary']);
  assert.deepEqual(incomplete.missedInvariants, [], `${mode} bounded fallback recovers source/test verification`);
  assert.ok(incomplete.fallbackFiles.includes('src/cache.js'));
  assert.ok(incomplete.fallbackFiles.includes('test/cache.test.js'));
  assert.deepEqual(byKey('incorrect',mode).wrongAssertions, ['TTL may be zero']);
  assert.ok(byKey('stale',mode).staleLinks.includes('docs/old-cache.md'));
  assert.deepEqual(byKey('stale',mode).missedInvariants, []);
}
assert.ok(byKey('complete','C').toolCalls > byKey('complete','B').toolCalls, 'graph parse overhead is counted');
console.log('knowledge pilot passed: 4 fixtures x 3 strategies; production graph API, deterministic navigation only');
