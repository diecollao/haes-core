import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const INDEX = 'docs/INDEX.md';
export const MANIFEST = '.haes/adoption.json';
export const CONFIG = '.haes/config.json';
export const SKILL = '.agents/skills/haes-project-orientation/SKILL.md';
export const ROLE = '.codex/agents/haes_project_explorer.toml';
const managedPaths = new Set([CONFIG, SKILL, ROLE, INDEX, MANIFEST]);
const staticPaths = [CONFIG, SKILL, ROLE];
const catalogPath = 'scripts/repository-adoption-assets.json';
export const schema = 'haes.repository.adoption.v1';
const artifactLimit = 192 * 1024;
const historyLimit = 12;
const ledgerLimit = 8 * 1024 * 1024;
export const sha = value => createHash('sha256').update(value).digest('hex');
export const json = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
export const hashPattern = /^[0-9a-f]{64}$/;
export const versionPattern = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
export const sessionPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const textHash = bytes => sha(bytes.toString('utf8').replaceAll('\r\n', '\n'));
export const encode = bytes => bytes?.toString('base64') ?? null;
export const decode = value => value === null ? null : Buffer.from(value, 'base64');

function stat(target) {
  try { return fs.lstatSync(target); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export function file(root, relative, limit = artifactLimit) {
  const parts = relative.split('/');
  let target = root;
  for (const [i, segment] of parts.entries()) {
    target = path.join(target, segment);
    const entry = stat(target);
    if (!entry) return null;
    if (entry.isSymbolicLink() || (i === parts.length - 1 ? !entry.isFile() : !entry.isDirectory())) {
      throw new Error(`Unsafe path: ${relative}`);
    }
    if (i === parts.length - 1 && entry.size > limit) throw new Error(`File exceeds size limit: ${relative}`);
  }
  const bytes = fs.readFileSync(target);
  if (bytes.length > limit) throw new Error(`File exceeds size limit: ${relative}`);
  return bytes;
}

export function makeDirectory(root, relative) {
  let current = root;
  for (const part of relative.split('/').filter(Boolean)) {
    current = path.join(current, part);
    try { fs.mkdirSync(current, { mode: 0o755 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    const entry = fs.lstatSync(current);
    if (entry.isSymbolicLink() || !entry.isDirectory()) throw new Error(`Unsafe directory: ${relative}`);
  }
  return current;
}

// Recheck the preimage and create absent files exclusively. Other local writers
// should coordinate with this CLI before editing the same paths.
export function replace(root, relative, before, after, privateFile = false) {
  const assertCurrent = () => {
    if (encode(file(root, relative, privateFile ? ledgerLimit : artifactLimit)) !== before) {
      throw new Error(`File changed during operation: ${relative}`);
    }
  };
  assertCurrent();
  if (before === after) return;
  const target = path.join(root, relative);
  if (after === null) {
    fs.unlinkSync(target);
    return;
  }
  const parent = makeDirectory(root, path.posix.dirname(relative) === '.' ? '' : path.posix.dirname(relative));
  const temp = path.join(parent, `.haes-${randomUUID()}.tmp`);
  try {
    const mode = privateFile ? 0o600 : before === null ? 0o644 : fs.lstatSync(target).mode & 0o777;
    fs.writeFileSync(temp, decode(after), { flag: 'wx', mode });
    assertCurrent();
    if (before === null) fs.linkSync(temp, target);
    else fs.renameSync(temp, target);
  } finally {
    try { fs.unlinkSync(temp); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

export function git(root, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^git_/i.test(key)));
  return execFileSync('git', ['--no-optional-locks', '--no-replace-objects', '-c', 'core.fsmonitor=false',
    '-c', 'protocol.allow=never', '-C', root, ...args], {
    env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000, maxBuffer: 256 * 1024,
  });
}

function pathFromGit(root, argument) {
  return fs.realpathSync.native(git(root, ['rev-parse', '--path-format=absolute', argument]).toString('utf8').replace(/\r?\n$/, ''));
}

function identity(directory) {
  const entry = fs.statSync(directory, { bigint: true });
  // Device, file ID and creation time survive subdirectories, worktrees and
  // same-filesystem moves. Some filesystems provide no file ID.
  return sha(entry.ino !== 0n ? `${entry.dev}:${entry.ino}:${entry.birthtimeNs}` :
    process.platform === 'win32' ? directory.toLowerCase() : directory);
}

function contains(root, target) {
  const relative = path.relative(root, target);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

export function locate(rootArg, homeArg) {
  const cwd = path.resolve(rootArg);
  let root;
  try { root = pathFromGit(cwd, '--show-toplevel'); }
  catch (error) {
    if (/not a git repository|this operation must be run in a work tree/i.test(error.stderr?.toString() ?? '')) return null;
    throw new Error('Could not resolve the Git worktree.', { cause: error });
  }
  const common = pathFromGit(root, '--git-common-dir');
  const worktree = pathFromGit(root, '--git-dir');
  const homePath = path.resolve(homeArg);
  const home = stat(homePath) ? fs.realpathSync.native(homePath) : homePath;
  if (stat(homePath)?.isSymbolicLink() || (stat(homePath) && !stat(homePath).isDirectory())) throw new Error('Unsafe Codex home.');
  const state = 'haes-core/repositories';
  if (contains(root, path.join(home, state)) || contains(common, path.join(home, state))) {
    throw new Error('Repository adoption state must be outside the project and its Git directory.');
  }
  if (stat(home)) {
    let homeInGit = false;
    try {
      homeInGit = git(home, ['rev-parse', '--is-inside-work-tree', '--is-inside-git-dir']).toString('utf8').trim().split(/\r?\n/).includes('true');
    }
    catch (error) {
      if (!/not a git repository/i.test(error.stderr?.toString() ?? '')) throw error;
    }
    if (homeInGit) throw new Error('Repository adoption state must be outside Git working trees and Git directories.');
  }
  const repositoryId = identity(common);
  return { root, home, state, repositoryId, store: `${state}/${repositoryId}`, worktreeId: identity(worktree) };
}

export function installation({ home }) {
  const registered = JSON.parse(file(home, 'haes-core/installation.json', ledgerLimit)?.toString('utf8') ?? 'null');
  if (registered?.schema !== 'haes-core-installation.v1' || !versionPattern.test(registered.version) ||
      typeof registered.runtimeRoot !== 'string' || !path.isAbsolute(registered.runtimeRoot)) throw new Error('Missing or invalid global HAES installation registration.');
  const relative = `haes-core/releases/${registered.version}/router`;
  const runtime = path.join(home, relative);
  // Python can register a Windows short path while Node resolves the physical Codex home.
  if (path.relative(runtime, registered.runtimeRoot) !== '' && (process.platform !== 'win32' ||
      path.relative(runtime, fs.realpathSync.native(registered.runtimeRoot)) !== '')) {
    throw new Error('Global HAES runtime path disagrees with its release registration.');
  }
  const pkg = JSON.parse(file(home, `${relative}/package.json`)?.toString('utf8') ?? 'null');
  if (pkg?.name !== 'decision-task-router' || pkg.version !== registered.version) throw new Error('Global HAES runtime version disagrees with its release registration.');
  for (const name of ['haes-repository.mjs', 'repository-adoption-state.mjs', 'knowledge-bootstrap.mjs', 'knowledge-graph.mjs']) {
    if (!file(home, `${relative}/scripts/${name}`)) throw new Error(`Global HAES runtime is missing ${name}.`);
  }
  const expected = record => {
    const bytes = file(home, `haes-core/releases/${record.version}/router/${catalogPath}`);
    if (!bytes || sha(bytes) !== record.repositoryAdoptionAssetsSha256) throw new Error(`Global HAES adoption asset catalog failed verification for ${record.version}.`);
    const value = JSON.parse(bytes.toString('utf8'));
    if (value?.schema !== 'haes.repository.assets.v1' || !sameKeys(value.files, staticPaths) ||
        staticPaths.some(name => typeof value.files[name] !== 'string' || Buffer.byteLength(value.files[name]) > artifactLimit)) {
      throw new Error(`Invalid global HAES adoption asset catalog for ${record.version}.`);
    }
    const assets = new Map(staticPaths.map(name => [name, Buffer.from(value.files[name])]));
    return { assets, hashes: Object.fromEntries([...assets].map(([name, content]) => [name, textHash(content)])) };
  };
  const current = expected(registered);
  const previous = new Map();
  let record = registered.previousInstallation;
  for (let i = 0; record && i < historyLimit; i++, record = record.previousInstallation) {
    if (record.schema !== 'haes-core-installation.v1' || !versionPattern.test(record.version) ||
        !hashPattern.test(record.repositoryAdoptionAssetsSha256 ?? '')) continue;
    try { if (!previous.has(record.version)) previous.set(record.version, expected(record)); }
    catch { /* A damaged old release cannot authorize replacement of its old project assets. */ }
  }
  return { version: registered.version, runtime, current, previous };
}

function sameKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

export function manifest(version, hashes, index = null) {
  return { schema, version, files: hashes, index };
}

export function adoptionManifest(bytes, global) {
  if (!bytes) return null;
  try {
    const value = JSON.parse(bytes.toString('utf8'));
    if (value?.schema !== schema || typeof value.version !== 'string' || !versionPattern.test(value.version) ||
        !sameKeys(value.files, staticPaths) || staticPaths.some(name => !hashPattern.test(value.files[name])) ||
        (value.index !== null && (value.index?.path !== INDEX || !hashPattern.test(value.index.sha256)))) return null;
    const catalog = global?.previous.get(value.version) ?? global?.current;
    if (catalog && staticPaths.some(name => catalog.hashes[name] !== value.files[name])) return null;
    const hashes = catalog?.hashes ?? Object.fromEntries(staticPaths.map(name => [name, value.files[name]]));
    const expected = manifest(value.version, hashes, value.index === null ? null : { path: INDEX, sha256: value.index.sha256 });
    return textHash(bytes) === textHash(json(expected)) ? expected : null;
  } catch { return null; }
}

export function repositoryRequestTarget(root, personal) {
  const names = [path.basename(root)];
  try {
    const origin = git(root, ['config', '--local', '--get', 'remote.origin.url']).toString('utf8').trim();
    const remote = /^(?:[a-z]+:\/\/[^\s/]+\/|[^\s/:]+@[^\s/:]+:)([\w.-]+\/[\w.-]+?)\/?$/i.exec(origin)?.[1];
    if (remote) names.push(remote.replace(/\.git$/i, ''));
  } catch { /* A local checkout can still be named explicitly by its directory. */ }
  return { names: names.map(name => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()), personal };
}

export function approvalPhrase(challenge) {
  return `APPROVE HAES ${challenge.operation.toUpperCase()} ${sha(JSON.stringify(challenge)).slice(0, 16)}`;
}

export function sessionFile({ store }, session) {
  return `${store}/sessions/${sha(session)}.json`;
}

export function readLocal(ctx, relative, fallback = null) {
  const bytes = file(ctx.home, relative, ledgerLimit);
  return bytes === null ? fallback : JSON.parse(bytes.toString('utf8'));
}

export function writeLocal(ctx, relative, value) {
  replace(ctx.home, relative, encode(file(ctx.home, relative, ledgerLimit)), value === null ? null : encode(json(value)), true);
}

function processExists(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

export async function withLock(ctx, action) {
  const relative = `${ctx.store}/operation.lock`;
  const token = encode(json({ pid: process.pid, nonce: randomUUID() }));
  const previous = file(ctx.home, relative);
  if (previous) {
    const { pid } = JSON.parse(previous.toString('utf8'));
    if (!Number.isSafeInteger(pid) || pid < 1 || processExists(pid)) throw new Error('Another repository adoption operation holds the lock.');
    replace(ctx.home, relative, encode(previous), null, true);
  }
  replace(ctx.home, relative, null, token, true);
  try { return await action(); }
  finally { replace(ctx.home, relative, token, null, true); }
}

function validTransaction(transaction) {
  return transaction && ['init', 'repair', 'update'].includes(transaction.operation) && Array.isArray(transaction.changes) &&
    transaction.changes.length > 0 && transaction.changes.length <= managedPaths.size &&
    new Set(transaction.changes.map(change => change?.path)).size === transaction.changes.length &&
    transaction.changes.every(change => managedPaths.has(change?.path) &&
      [change.before, change.after].every(value => value === null || (typeof value === 'string' && value.length <= artifactLimit * 2 &&
        decode(value).length <= artifactLimit && encode(decode(value)) === value)) && change.before !== change.after && change.after !== null);
}

export function readLedger(ctx) {
  const ledger = readLocal(ctx, `${ctx.store}/${ctx.worktreeId}.json`, { history: [], pending: null, epoch: null, baseline: null });
  if (!ledger || !Array.isArray(ledger.history) || ledger.history.length > historyLimit || !ledger.history.every(validTransaction) ||
      (ledger.pending !== null && (!['forward', 'backward'].includes(ledger.pending?.direction) || !validTransaction(ledger.pending?.transaction))) ||
      (ledger.epoch !== null && typeof ledger.epoch !== 'string') ||
      (ledger.baseline !== null && !hashPattern.test(ledger.baseline)) ||
      (ledger.rolledBackAt !== undefined && (!Number.isSafeInteger(ledger.rolledBackAt) || ledger.rolledBackAt < 0))) {
    throw new Error('Invalid local adoption journal.');
  }
  return ledger;
}

export function saveLedger(ctx, ledger) {
  writeLocal(ctx, `${ctx.store}/${ctx.worktreeId}.json`, ledger);
}

export function reversePending(ledger) {
  return ledger.pending.direction === 'forward' ? 'backward' : 'forward';
}

export function applyJournal(ctx, transaction, direction) {
  const from = direction === 'forward' ? 'before' : 'after';
  const to = direction === 'forward' ? 'after' : 'before';
  const ordered = direction === 'forward' ? transaction.changes : [...transaction.changes].reverse();
  for (const change of ordered) {
    const present = encode(file(ctx.root, change.path));
    if (present !== change[from] && present !== change[to]) {
      throw new Error(`Adoption journal conflicts with a later edit: ${change.path}`);
    }
  }
  for (const change of ordered) {
    const present = encode(file(ctx.root, change.path));
    if (present !== change[to]) replace(ctx.root, change.path, change[from], change[to]);
  }
}

export function nextHistory(ledger, transaction, direction) {
  return direction === 'forward' ? [...ledger.history, transaction].slice(-historyLimit) : ledger.history.slice(0, -1);
}

export function historicArtifact(ctx, ledger, relative, expectedHash) {
  const matches = bytes => bytes && (!expectedHash || textHash(bytes) === expectedHash);
  for (const tx of [...ledger.history].reverse()) {
    const change = tx.changes.find(record => record.path === relative);
    if (change && matches(decode(change.after))) return decode(change.after);
  }
  let tracked;
  try { tracked = git(ctx.root, ['show', `HEAD:${relative}`]); } catch { return null; }
  return tracked.length <= artifactLimit && matches(tracked) ? tracked : null;
}

// Shared by the installed router and CLI. A self-hashing receipt alone does not
// authorize a dirty baseline. Reconstruct the challenge against actual Git IDs,
// compare the completed journal and trust only canonical versioned artifacts.
export function verifyBaselineEvidence(home, digest, receipt) {
  const ctx = locate(receipt.worktree, home);
  if (!ctx || ctx.root !== receipt.worktree) return false;
  const ledger = readLedger(ctx);
  const record = ledger.history.at(-1);
  const challenge = record?.approval;
  if (ledger.pending || ledger.baseline !== digest || !challenge || !receipt.challenge ||
      JSON.stringify(challenge) !== JSON.stringify(receipt.challenge) ||
      challenge.repositoryId !== ctx.repositoryId || challenge.worktreeId !== ctx.worktreeId ||
      challenge.session !== receipt.session || challenge.head !== receipt.baseRevision ||
      challenge.operation.split(' ', 1)[0] !== record.operation || approvalPhrase(challenge) !== receipt.approvalPhrase) return false;
  if (Object.hasOwn(challenge, 'request') && (!['init', 'update'].includes(challenge.operation) ||
      !hashPattern.test(challenge.fingerprint) || record.changes.some(change => change.path === INDEX))) return false;
  const global = installation(ctx);
  const catalog = global.version === challenge.version ? global.current : global.previous.get(challenge.version);
  if (!catalog || record.changes.length !== receipt.entries.length) return false;
  const manifestBytes = file(ctx.root, MANIFEST);
  const project = adoptionManifest(manifestBytes, global);
  if (!project) return false;
  const projectCatalog = global.previous.get(project.version) ?? global.current;
  for (const entry of receipt.entries) {
    const change = record.changes.find(item => item.path === entry.path);
    const after = change && decode(change.after);
    if (!after || sha(after) !== entry.sha256) return false;
    if (entry.path === MANIFEST && !after.equals(manifestBytes)) return false;
    if (projectCatalog.assets.has(entry.path) && textHash(after) !== projectCatalog.hashes[entry.path]) return false;
    if (entry.path === INDEX && (textHash(after) !== project.index?.sha256 ||
        (record.operation === 'init' && (challenge.operation !== 'init with docs/INDEX.md' ||
          !hashPattern.test(record.review?.selectionDigest ?? '') ||
          record.review.indexDigest !== textHash(after) || record.review.planFingerprint !== challenge.fingerprint)))) return false;
  }
  return true;
}
