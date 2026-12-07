import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createReviewPlan, applyReviewedSelection } from '../scripts/knowledge-bootstrap.mjs';
import { buildGraph, validateGraph } from '../scripts/knowledge-graph.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'haes-knowledge-bootstrap-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'docs'), { recursive: true });
  await mkdir(path.join(root, 'src'), { recursive: true });
  await mkdir(path.join(root, 'test'), { recursive: true });
  await writeFile(path.join(root, 'README.md'), '# Product\nRead docs.\n');
  await writeFile(path.join(root, 'docs', 'architecture.md'), '# Architecture\n```haes-knowledge\n{"id":"arch","title":"Architecture","kind":"architecture","status":"verified","domains":["system"],"sources":[{"path":"src/main.mjs","symbol":"main"}],"tests":[{"path":"test/main.test.mjs"}],"relationships":[]}\n```\n');
  await writeFile(path.join(root, 'docs', 'copy.md'), '# Product\nRead docs.\n');
  await writeFile(path.join(root, 'package.json'), '{"name":"fixture"}\n');
  await writeFile(path.join(root, 'src', 'main.mjs'), 'export const main = () => 1;\n');
  await writeFile(path.join(root, 'test', 'main.test.mjs'), 'import { test } from "node:test";\ntest("fixture",()=>{});\n');
  return root;
}

test('plan is bounded read-only evidence, detects duplicate files and metadata', async t => {
  const root = await fixture(t);
  const plan = await createReviewPlan(root);
  assert.equal(plan.schema, 'haes.knowledge-bootstrap.plan.v1');
  assert.equal(plan.index.state, 'absent');
  assert.deepEqual(plan.duplicates[0].paths, ['README.md', 'docs/copy.md']);
  assert.equal(plan.inventory.find(f => f.path === 'docs/architecture.md').metadata[0].value.id, 'arch');
  assert.equal(plan.inventory.find(f => f.path === 'package.json').kind, 'manifest');
  assert.equal(plan.inventory.find(f => f.path === 'test/main.test.mjs').kind, 'test');
  assert.equal(plan.truncated, false);
  assert.equal((await readFile(path.join(root, 'docs', 'architecture.md'), 'utf8')).startsWith('# Architecture'), true);
});

test('apply requires reviewed explicit sources, creates concise index, and is idempotent', async t => {
  const root = await fixture(t);
  const selection = path.join(root, 'selection.json');
  const plan = await createReviewPlan(root);
  const value = { schema: 'haes.knowledge-bootstrap.selection.v1', reviewed: true, planFingerprint: plan.fingerprint, sources: [{ path: 'docs/architecture.md', title: 'Architecture', reason: 'Verified system boundaries and references.' }] };
  await writeFile(selection, JSON.stringify(value));
  assert.equal((await applyReviewedSelection(root, selection)).outcome, 'CREATED');
  const first = await readFile(path.join(root, 'docs', 'INDEX.md'), 'utf8');
  assert.match(first, /\[Architecture\]\(architecture\.md\)/);
  const graph = buildGraph({ root });
  assert.deepEqual(validateGraph(graph), []);
  assert.ok(graph.documents.some(d => d.path === 'docs/architecture.md'));
  assert.equal((await applyReviewedSelection(root, selection)).outcome, 'NOT_CHANGED');
  assert.equal(await readFile(path.join(root, 'docs', 'INDEX.md'), 'utf8'), first);
  value.reviewed = false;
  await writeFile(selection, JSON.stringify(value));
  await assert.rejects(applyReviewedSelection(root, selection), /reviewed=true/);
});

test('existing index is preserved and update is suggested', async t => {
  const root = await fixture(t);
  await writeFile(path.join(root, 'docs', 'INDEX.md'), '# Existing curated index\n');
  const selection = path.join(root, 'selection.json');
  const plan = await createReviewPlan(root);
  await writeFile(selection, JSON.stringify({ schema: 'haes.knowledge-bootstrap.selection.v1', reviewed: true, planFingerprint: plan.fingerprint, sources: [{ path: 'docs/architecture.md', reason: 'Reviewed.' }] }));
  assert.equal((await applyReviewedSelection(root, selection)).outcome, 'EXISTS_PRESERVED');
  assert.equal(await readFile(path.join(root, 'docs', 'INDEX.md'), 'utf8'), '# Existing curated index\n');
});

test('generated index links files with spaces, fragments and URL punctuation', async t => {
  const root = await fixture(t);
  const filename = 'Architecture overview #2 (100%).md';
  const document = `docs/${filename}`;
  await writeFile(path.join(root, document), '# Architecture overview\n');
  const selection = path.join(root, 'selection.json');
  const plan = await createReviewPlan(root);
  await writeFile(selection, JSON.stringify({ schema: 'haes.knowledge-bootstrap.selection.v1', reviewed: true,
    planFingerprint: plan.fingerprint, sources: [{ path: document, title: 'Architecture [current]', reason: 'Verified.' }] }));
  assert.equal((await applyReviewedSelection(root, selection)).outcome, 'CREATED');
  assert.match(await readFile(path.join(root, 'docs/INDEX.md'), 'utf8'),
    /\[Architecture &#91;current&#93;\]\(Architecture%20overview%20%232%20%28100%25%29\.md\)/);
  const graph = buildGraph({root});
  assert.deepEqual(validateGraph(graph), []);
  assert.ok(graph.documents.some(item => item.path === document));
});

test('inventory reports Markdown not reachable from the existing knowledge index', async t => {
  const root = await fixture(t);
  await writeFile(path.join(root, 'docs', 'INDEX.md'), '# Index\n\n[Product](../README.md)\n');
  const plan = await createReviewPlan(root);
  assert.ok(plan.unreachableDocumentation.some(d => d.path === 'docs/architecture.md'));
  assert.ok(!plan.unreachableDocumentation.some(d => d.path === 'docs/INDEX.md'));
});

test('apply refuses a symlinked docs parent before reading or changing outside index', async t => {
  const root = await fixture(t);
  const outside = await mkdtemp(path.join(os.tmpdir(), 'haes-knowledge-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(path.join(outside, 'INDEX.md'), '# External sentinel\n');
  await rm(path.join(root, 'docs'), { recursive: true });
  await symlink(outside, path.join(root, 'docs'), 'junction');
  const plan = await createReviewPlan(root);
  assert.equal(plan.index.state, 'unsafe_docs_parent');
  const selection = path.join(root, 'selection.json');
  await writeFile(selection, JSON.stringify({ schema: 'haes.knowledge-bootstrap.selection.v1', reviewed: true, planFingerprint: plan.fingerprint, sources: [{ path: 'README.md', reason: 'Reviewed.' }] }));
  await assert.rejects(applyReviewedSelection(root, selection), /symlink or non-directory docs parent/i);
  assert.equal(await readFile(path.join(outside, 'INDEX.md'), 'utf8'), '# External sentinel\n');
});

test('apply rejects a selection when the reviewed inventory has drifted', async t => {
  const root = await fixture(t);
  const plan = await createReviewPlan(root);
  const selection = path.join(root, 'selection.json');
  await writeFile(selection, JSON.stringify({ schema: 'haes.knowledge-bootstrap.selection.v1', reviewed: true, planFingerprint: plan.fingerprint, sources: [{ path: 'docs/architecture.md', reason: 'Reviewed.' }] }));
  await writeFile(path.join(root, 'docs', 'architecture.md'), '# Changed after review\n');
  await assert.rejects(applyReviewedSelection(root, selection), /Selection is stale/);
});

test('bounded inventory and invalid metadata are reported without inventing facts', async t => {
  const root = await fixture(t);
  await writeFile(path.join(root, 'docs', 'bad.md'), '```haes-knowledge\nnot json\n```');
  const plan = await createReviewPlan(root, { files: 2 });
  assert.equal(plan.truncated, true);
  const full = await createReviewPlan(root);
  assert.ok(full.unknownCandidates.some(c => c.path === 'docs/bad.md'));
  assert.equal(full.unknownCandidates.find(c => c.path === 'docs/bad.md').reason, 'invalid_haes_knowledge_metadata');
});
