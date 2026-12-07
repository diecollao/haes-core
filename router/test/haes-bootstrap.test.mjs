import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run } from '../scripts/haes-bootstrap.mjs';
import { createReviewPlan } from '../scripts/knowledge-bootstrap.mjs';

async function repo(t, existing = false) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haes-adoption-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'docs'), { recursive: true });
  await writeFile(path.join(root, 'README.md'), '# Existing product\n\nA real project description.\n');
  await writeFile(path.join(root, 'docs', 'architecture.md'), '# Observed architecture\n\nVerified from source and tests.\n');
  if (existing) await writeFile(path.join(root, 'AGENTS.md'), '# Existing project policy\nKeep this exact.\n');
  return root;
}

test('new project plan is read-only and exposes only evidence, never invented architecture', async t => {
  const root = await repo(t);
  const before = (await readdir(root)).sort();
  const result = await run({ mode: 'plan', root });
  assert.equal(result.bootstrapPolicy.outcome, 'REVIEW_REQUIRED');
  assert.equal(result.bootstrapPolicy.writes, false);
  assert.deepEqual((await readdir(root)).sort(), before);
  assert.equal(result.index.state, 'absent');
  assert.ok(result.inventory.some(f => f.path === 'docs/architecture.md'));
  assert.match(result.note, /does not establish architecture/);
});

test('existing non-HAES project retains all local instructions during global planning', async t => {
  const root = await repo(t, true);
  const sentinel = await readFile(path.join(root, 'AGENTS.md'), 'utf8');
  const result = await run({ mode: 'plan', root });
  assert.equal(result.bootstrapPolicy.writes, false);
  assert.equal(await readFile(path.join(root, 'AGENTS.md'), 'utf8'), sentinel);
  assert.equal(result.index.state, 'absent');
});

test('apply requires owner and exact write-scope authorization', async t => {
  const root = await repo(t);
  await assert.rejects(run({ mode: 'apply', root, selection: 'ignored' }), /owner confirmation/);
  await assert.rejects(run({ mode: 'apply', root, selection: 'ignored', ownerConfirmed: true, approvedScope: 'AGENTS.md' }), /owner confirmation/);
  assert.equal((await readdir(path.join(root, 'docs'))).length, 1);
});

test('approved bootstrap is idempotent and only creates the reviewed navigation index', async t => {
  const root = await repo(t);
  const plan = await createReviewPlan(root);
  const selection = path.join(os.tmpdir(), `haes-selection-${process.pid}-${Date.now()}.json`);
  t.after(() => rm(selection, { force: true }));
  await writeFile(selection, JSON.stringify({ schema: 'haes.knowledge-bootstrap.selection.v1', reviewed: true,
    planFingerprint: plan.fingerprint, sources: [{ path: 'docs/architecture.md', title: 'Architecture', reason: 'Manually verified source of truth.' }] }));
  const args = { mode: 'apply', root, selection, ownerConfirmed: true, approvedScope: 'docs/INDEX.md' };
  assert.equal((await run(args)).outcome, 'CREATED');
  const index = await readFile(path.join(root, 'docs', 'INDEX.md'), 'utf8');
  assert.match(index, /Manually verified source of truth/);
  assert.equal((await run(args)).outcome, 'NOT_CHANGED');
  assert.equal(await readFile(path.join(root, 'docs', 'INDEX.md'), 'utf8'), index);
  assert.equal(await readFile(path.join(root, 'docs', 'architecture.md'), 'utf8'), '# Observed architecture\n\nVerified from source and tests.\n');
});
