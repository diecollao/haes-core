#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReviewPlan, applyReviewedSelection } from './knowledge-bootstrap.mjs';

function parse(argv) {
  const [mode, ...rest] = argv;
  const opts = { mode, root: null, selection: null, ownerConfirmed: false, approvedScope: null };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--root') opts.root = rest[++i];
    else if (arg === '--selection') opts.selection = rest[++i];
    else if (arg === '--owner-confirmed') opts.ownerConfirmed = true;
    else if (arg === '--approved-scope') opts.approvedScope = rest[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!['plan', 'apply'].includes(mode) || !opts.root) throw new Error('Usage: haes-bootstrap.mjs plan --root REPOSITORY | apply --root REPOSITORY --selection REVIEWED.json --owner-confirmed --approved-scope docs/INDEX.md');
  if (mode === 'apply' && (!opts.selection || !opts.ownerConfirmed || opts.approvedScope !== 'docs/INDEX.md')) {
    throw new Error('Apply requires an explicit repository-owner confirmation and exact approval for docs/INDEX.md.');
  }
  return opts;
}

export async function run(options) {
  const root = path.resolve(options.root);
  if (options.mode === 'plan') {
    const plan = await createReviewPlan(root);
    return { ...plan, bootstrapPolicy: {
      outcome: 'REVIEW_REQUIRED',
      writes: false,
      reason: plan.index.state === 'exists' ? 'Existing index preserved.' : 'Only evidence inventory was produced; no architecture is inferred.',
      applyRequirements: ['reviewed source selection bound to this fingerprint', 'repository owner confirmation', 'explicit approval of docs/INDEX.md']
    } };
  }
  if (!options.ownerConfirmed || options.approvedScope !== 'docs/INDEX.md') throw new Error('Refusing to write without owner confirmation and exact approved scope.');
  const result = await applyReviewedSelection(root, options.selection);
  return { ...result, bootstrapPolicy: { ownerConfirmed: true, approvedScope: 'docs/INDEX.md' } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.stdout.write(`${JSON.stringify(await run(parse(process.argv.slice(2))), null, 2)}\n`); }
  catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
