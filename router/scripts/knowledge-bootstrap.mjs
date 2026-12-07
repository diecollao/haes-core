#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGraph } from './knowledge-graph.mjs';

const DEFAULT_LIMITS = { files: 500, entries: 5000, fileBytes: 128 * 1024, totalBytes: 2 * 1024 * 1024 };
const MANIFESTS = new Set(['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'Makefile', 'pom.xml', 'build.gradle', 'build.gradle.kts']);
const ENTRY_DIRS = new Set(['src', 'app', 'lib', 'scripts', 'test', 'tests']);
const SKIP_DIRS = new Set(['.git', 'node_modules', 'vendor', 'dist', 'build', 'target', '.next', '.venv', 'coverage']);

function sha(text) { return createHash('sha256').update(text).digest('hex'); }
function isInside(root, candidate) { const rel = path.relative(root, candidate); return rel !== '' && !rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel); }
function relPosix(root, candidate) { return path.relative(root, candidate).split(path.sep).join('/'); }
function isCandidate(rel) {
  const base = path.basename(rel);
  if (base.toLowerCase().endsWith('.md') || MANIFESTS.has(base)) return true;
  return ENTRY_DIRS.has(rel.split('/')[0]) && /\.(mjs|cjs|js|ts|tsx|jsx|py|rs|go|java|kt|sh)$/.test(base);
}
function extractMetadata(content) {
  const blocks = [...content.matchAll(/```haes-knowledge\s*\r?\n([\s\S]*?)\r?\n```/g)];
  return blocks.map((m, i) => {
    try { return { block: i + 1, value: JSON.parse(m[1]), valid: true }; }
    catch { return { block: i + 1, valid: false, issue: 'invalid_json' }; }
  });
}
async function walk(root, limits) {
  const found = []; let totalBytes = 0; let scannedEntries = 0; let truncated = false;
  async function visit(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (found.length >= limits.files || scannedEntries >= limits.entries || totalBytes >= limits.totalBytes) { truncated = true; return; }
      scannedEntries++;
      const abs = path.join(dir, ent.name), rel = relPosix(root, abs);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) { if (!SKIP_DIRS.has(ent.name)) await visit(abs); if (truncated) return; continue; }
      if (!ent.isFile() || !isCandidate(rel)) continue;
      const stat = await fs.stat(abs);
      if (stat.size > limits.fileBytes || totalBytes + stat.size > limits.totalBytes) { found.push({ path: rel, kind: kind(rel), status: 'unknown', reason: 'size_limit', bytes: stat.size }); truncated = true; continue; }
      const content = await fs.readFile(abs, 'utf8'); totalBytes += stat.size;
      found.push({ path: rel, kind: kind(rel), bytes: stat.size, sha256: sha(content), metadata: rel.toLowerCase().endsWith('.md') ? extractMetadata(content) : [], status: 'candidate' });
    }
  }
  await visit(root);
  return { files: found, totalBytes, truncated };
}
function kind(rel) {
  const base = path.basename(rel);
  if (base.toLowerCase().endsWith('.md')) return 'documentation';
  if (MANIFESTS.has(base)) return 'manifest';
  return /(^|\/)(test|tests)\//.test(rel) || /\.(test|spec)\./.test(base) ? 'test' : 'entrypoint_or_source';
}
function duplicateCandidates(files) {
  const byHash = new Map();
  for (const file of files) if (file.sha256) byHash.set(file.sha256, [...(byHash.get(file.sha256) ?? []), file.path]);
  return [...byHash.entries()].filter(([, paths]) => paths.length > 1).map(([digest, paths]) => ({ sha256: digest, paths: paths.sort() }));
}
export async function createReviewPlan(rootPath, limits = DEFAULT_LIMITS) {
  const root = await fs.realpath(rootPath);
  const inventory = await walk(root, { ...DEFAULT_LIMITS, ...limits });
  const docsPath = path.join(root, 'docs'), indexPath = path.join(docsPath, 'INDEX.md');
  let index = { path: 'docs/INDEX.md', state: 'absent' };
  try {
    const docsStat = await fs.lstat(docsPath);
    if (docsStat.isSymbolicLink() || !docsStat.isDirectory()) index.state = 'unsafe_docs_parent';
    else if (await fs.realpath(docsPath) !== docsPath) index.state = 'unsafe_docs_parent';
    else {
      try { const st = await fs.lstat(indexPath); index.state = st.isSymbolicLink() ? 'unsafe_symlink' : st.isFile() ? 'exists' : 'unsafe_index_type'; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  let graph = null;
  if (index.state === 'exists') graph = buildGraph({ root });
  const reachable = new Set(graph?.documents.map(d => d.path) ?? []);
  const documentation = inventory.files.filter(f => f.kind === 'documentation');
  return {
    schema: 'haes.knowledge-bootstrap.plan.v1', root,
    bounds: { maxFiles: limits.files ?? DEFAULT_LIMITS.files, maxEntries: limits.entries ?? DEFAULT_LIMITS.entries, maxFileBytes: limits.fileBytes ?? DEFAULT_LIMITS.fileBytes, maxTotalBytes: limits.totalBytes ?? DEFAULT_LIMITS.totalBytes },
    inventory: inventory.files,
    duplicates: duplicateCandidates(inventory.files),
    unknownCandidates: inventory.files.filter(f => f.status === 'unknown' || (f.metadata ?? []).some(m => !m.valid)).map(f => ({ path: f.path, reason: f.status === 'unknown' ? f.reason : 'invalid_haes_knowledge_metadata' })),
    unreachableDocumentation: graph ? documentation.filter(f => !reachable.has(f.path)).map(f => ({ path: f.path, reason: 'not_reachable_from_existing_index' })) : [],
    index, truncated: inventory.truncated,
    fingerprint: sha(JSON.stringify(inventory.files.filter(f => f.sha256 && f.path !== 'docs/INDEX.md').map(f => [f.path, f.sha256]).sort(([a], [b]) => a.localeCompare(b)))),
    note: 'Inventory is evidence for human review. It does not establish architecture, authority, ownership, or completeness.'
  };
}
function renderIndex(selection, inventory) {
  const byPath = new Map(inventory.map(f => [f.path, f]));
  const lines = ['# Documentation index', '', 'Selected documentation sources reviewed for this navigation index:', ''];
  for (const item of selection.sources) {
    if (!item || typeof item.path !== 'string' || typeof item.reason !== 'string' || !item.reason.trim() ||
        (item.title !== undefined && typeof item.title !== 'string')) {
      throw new Error('Each selected document requires a path, review reason and optional title.');
    }
    if (item.path === 'docs/INDEX.md') throw new Error('docs/INDEX.md is the generated navigation target and cannot be selected as a source.');
    const f = byPath.get(item.path);
    if (!f || f.kind !== 'documentation') throw new Error(`Selected source is not an inventoried Markdown file: ${item.path}`);
    const title = item.title?.trim() || path.basename(item.path, path.extname(item.path));
    const label = title.replaceAll('&', '&amp;').replace(/[\[\]<>`]/g, c => `&#${c.charCodeAt(0)};`).replace(/\s+/g, ' ');
    const link = path.posix.relative('docs', item.path).split('/').map(segment =>
      encodeURIComponent(segment).replace(/[()]/g, c => c === '(' ? '%28' : '%29')).join('/');
    lines.push(`- [${label}](${link}) — ${item.reason.trim().replace(/\s+/g, ' ')}`);
  }
  return `${lines.join('\n')}\n`;
}
export async function prepareReviewedSelection(rootPath, selectionPath) {
  const root = await fs.realpath(rootPath);
  const selectionFile = await fs.lstat(selectionPath);
  if (!selectionFile.isFile() || selectionFile.size > DEFAULT_LIMITS.fileBytes) throw new Error('Selection must be a bounded regular file.');
  const selectionBytes = await fs.readFile(selectionPath);
  if (selectionBytes.length > DEFAULT_LIMITS.fileBytes) throw new Error('Selection exceeds the size limit.');
  const selection = JSON.parse(selectionBytes.toString('utf8'));
  if (selection.schema !== 'haes.knowledge-bootstrap.selection.v1' || selection.reviewed !== true || typeof selection.planFingerprint !== 'string' || !Array.isArray(selection.sources) || selection.sources.length === 0) {
    throw new Error('Selection must use schema v1, set reviewed=true, include the planFingerprint, and select at least one source.');
  }
  const plan = await createReviewPlan(root);
  if (plan.truncated) throw new Error('Inventory reached a configured bound; refusing to apply an incomplete selection.');
  if (selection.planFingerprint !== plan.fingerprint) throw new Error('Selection is stale: repository inventory changed since review.');
  if (plan.index.state === 'unsafe_docs_parent') throw new Error('Refusing to access through a symlink or non-directory docs parent.');
  if (plan.index.state === 'unsafe_symlink') throw new Error('Refusing to write through docs/INDEX.md symlink.');
  if (plan.index.state === 'unsafe_index_type') throw new Error('Refusing to replace non-file docs/INDEX.md.');
  const content = renderIndex(selection, plan.inventory);
  if (Buffer.byteLength(content) > DEFAULT_LIMITS.fileBytes) throw new Error('Rendered index exceeds the size limit.');
  return { plan, content, selectionDigest: sha(selectionBytes) };
}

export async function applyReviewedSelection(rootPath, selectionPath) {
  const { plan, content } = await prepareReviewedSelection(rootPath, selectionPath);
  const root = plan.root;
  const output = path.join(root, 'docs', 'INDEX.md');
  if (plan.index.state === 'exists') {
    const old = await fs.readFile(output, 'utf8');
    if (old === content) return { outcome: 'NOT_CHANGED', path: 'docs/INDEX.md', sha256: sha(old) };
    return { outcome: 'EXISTS_PRESERVED', path: 'docs/INDEX.md', suggestion: 'Review the existing index and merge selected links manually.', proposedSha256: sha(content) };
  }
  const docsDir = path.join(root, 'docs');
  try {
    const st = await fs.lstat(docsDir);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('Refusing unsafe docs directory.');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  await fs.mkdir(docsDir, { recursive: true });
  const realDocs = await fs.realpath(docsDir);
  if (realDocs !== docsDir || !isInside(root, realDocs)) throw new Error('Unsafe docs directory resolution.');
  const temp = path.join(docsDir, `.INDEX.md.${process.pid}.tmp`);
  try {
    await fs.writeFile(temp, content, { flag: 'wx' });
    try { await fs.link(temp, output); }
    catch (error) { if (error.code !== 'EEXIST') throw error; return { outcome: 'EXISTS_PRESERVED', path: 'docs/INDEX.md', suggestion: 'Review the existing index and merge selected links manually.' }; }
  } finally { await fs.rm(temp, { force: true }); }
  const written = await fs.readFile(output, 'utf8');
  if (written !== content) throw new Error('Post-write validation failed.');
  return { outcome: 'CREATED', path: 'docs/INDEX.md', sha256: sha(content), bytes: Buffer.byteLength(content) };
}

async function main(argv) {
  const [mode, rootArg, selectionArg] = argv;
  if (!['plan', 'apply'].includes(mode) || !rootArg || (mode === 'apply' && !selectionArg)) throw new Error('Usage: node knowledge-bootstrap.mjs plan <repo-root> | apply <repo-root> <reviewed-selection.json>');
  const result = mode === 'plan' ? await createReviewPlan(rootArg) : await applyReviewedSelection(rootArg, selectionArg);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
}
