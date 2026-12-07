import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePlan } from '../dist/dag.js';

const unit = (id, dependencies = [], files = [`src/${id}.ts`]) => ({
  task_id: id, objective: `Implement ${id}`, dependencies, owned_files: files,
  read_scope: ['src'], write_scope: files, context_refs: ['contract-v1'],
  interface_contract: 'Stable public interface', invariants: ['No scope changes'],
  acceptance_criteria: ['Target behavior verified'], verification: ['focused check'],
  assigned_model: 'gpt-6-luna', reasoning_effort: 'high', execution_status: 'pending',
  escalation_policy: 'Escalate after two failed attempts',
});

test('DAG identifies unlocked work, dependencies and critical path', () => {
  const tasks = [unit('interface'), unit('a', ['interface']), unit('b', ['interface']), unit('integration', ['a', 'b'])];
  tasks[0].execution_status = 'completed';
  const result = analyzePlan(tasks);
  assert.deepEqual(result.ready, ['a', 'b']);
  assert.equal(result.criticalPath.length, 3);
  assert.equal(result.weightUnit, 'tasks');
  assert.equal(result.topologicalOrder[0], 'interface');
  assert.equal(result.topologicalOrder.at(-1), 'integration');
});

test('cycles, missing dependencies and duplicate IDs fail before scheduling', () => {
  assert.throws(() => analyzePlan([unit('a', ['b']), unit('b', ['a'])]), /DEPENDENCY_CYCLE/);
  assert.throws(() => analyzePlan([unit('a', ['missing'])]), /INVALID_DEPENDENCY/);
  assert.throws(() => analyzePlan([unit('a'), unit('a')]), /DUPLICATE_TASK/);
});

test('parallel writes reject shared files, overlapping directories and Windows case aliases', () => {
  for (const paths of [['src/shared.ts', 'src/shared.ts'], ['src', 'src/shared.ts'], ['src/Shared.ts', 'src/shared.ts']]) {
    assert.throws(() => analyzePlan([unit('a', [], [paths[0]]), unit('b', [], [paths[1]])]), /CONCURRENT_WRITE_CONFLICT/);
  }
  assert.doesNotThrow(() => analyzePlan([unit('a', [], ['src/shared.ts']), unit('b', ['a'], ['src/shared.ts'])]));
});

test('scope traversal, broad globs and ownership escape fail', () => {
  for (const path of ['../private', 'C:/private', 'src/**', '/absolute', 'src/file.ts:stream', 'src /file.ts', 'src./file.ts']) assert.throws(() => analyzePlan([unit('a', [], [path])]), /SCOPE/);
  assert.throws(() => analyzePlan([{ ...unit('a'), owned_files: ['elsewhere/file.ts'] }]), /OWNERSHIP_OUTSIDE_WRITE_SCOPE/);
});

test('measured estimates select weighted critical path and missing estimates stay explicit', () => {
  const tasks = [unit('a'), unit('b'), unit('c', ['a'])];
  Object.assign(tasks[0], { estimated_duration_ms: 2 });
  Object.assign(tasks[1], { estimated_duration_ms: 10 });
  Object.assign(tasks[2], { estimated_duration_ms: 3 });
  assert.deepEqual(analyzePlan(tasks).criticalPath, ['b']);
  assert.equal(analyzePlan(tasks).criticalPathWeight, 10);
  assert.equal(analyzePlan(tasks).weightUnit, 'milliseconds');
  delete tasks[2].estimated_duration_ms;
  assert.equal(analyzePlan(tasks).weightUnit, 'tasks');
});
