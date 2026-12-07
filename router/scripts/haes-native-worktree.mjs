#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { inspectGitWorktree, listGitWorktrees, publicationLookupArgs, removeGitWorktreeIfUnchanged, validatePushEndpointUrls } from '../dist/worktree-git.js';

const fields = ['repoRoot', 'commonDir', 'gitDir', 'worktreePath', 'fileIdentity', 'head', 'branch', 'registered', 'isMain', 'locked', 'prunable', 'junctionOrSymlink', 'exists', 'statusDigest'];
function git(cwd, args, credentials = false) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  Object.assign(env, { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1' });
  if (!credentials) env.GIT_CONFIG_NOSYSTEM = '1';
  const hooks = process.platform === 'win32' ? 'NUL' : '/dev/null';
  return execFileSync('git', ['--no-replace-objects', '--no-optional-locks', '-C', cwd, '-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${hooks}`, '-c', 'protocol.ext.allow=never', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env, timeout: 15000 }).trim();
}
const pathKey = (value) => {
  const ordinary = value.replace(/^\\\\\?\\/, '');
  let resolved;
  try { resolved = realpathSync.native(ordinary); }
  catch { resolved = path.resolve(ordinary); }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};
function parse(argv) {
  const [action, ...rest] = argv;
  if (!['plan', 'apply'].includes(action)) throw new Error('usage');
  const allowed = new Set(['--root', '--worktree', '--remote', '--ref', '--plan-fingerprint', '--inactive']);
  const o = {};
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i];
    if (!allowed.has(key) || key in o) throw new Error('arguments');
    if (key === '--inactive') { o.inactive = true; continue; }
    if (!rest[i + 1] || rest[i + 1].startsWith('--')) throw new Error('arguments');
    o[key] = rest[++i];
  }
  for (const key of ['--root', '--worktree', '--remote', '--ref']) if (!o[key]) throw new Error('arguments');
  if (action === 'apply' && (!o['--plan-fingerprint'] || !/^[a-f0-9]{64}$/.test(o['--plan-fingerprint']) || !o.inactive)) throw new Error('apply_requires_review_and_inactive');
  if (action === 'plan' && (o['--plan-fingerprint'] || o.inactive)) throw new Error('arguments');
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(o['--remote'])) throw new Error('remote_name');
  if (!/^refs\/heads\/[A-Za-z0-9][A-Za-z0-9._/-]{0,180}$/.test(o['--ref']) || o['--ref'].includes('..') || o['--ref'].endsWith('/') || o['--ref'].includes('//')) throw new Error('branch_ref');
  return { action, root: path.resolve(o['--root']), worktree: path.resolve(o['--worktree']), remote: o['--remote'], ref: o['--ref'], fingerprint: o['--plan-fingerprint'] };
}
function snapshot(root, wt, remote, ref) {
  const repo = realpathSync.native(root), target = path.resolve(wt);
  const top = realpathSync.native(git(repo, ['rev-parse', '--show-toplevel']));
  if (pathKey(top) !== pathKey(repo)) return { retain: 'invalid_repository_root' };
  const entries = listGitWorktrees(repo);
  if (!entries.some((x) => pathKey(x.path) === pathKey(target))) return { retain: 'not_exact_linked_worktree' };
  const names = git(repo, ['remote']).split(/\r?\n/).filter(Boolean);
  if (!names.includes(remote)) return { retain: 'remote_not_configured' };
  const s = inspectGitWorktree(repo, target);
  if (!s.exists || !s.registered || s.isMain) return { retain: s.isMain ? 'primary_worktree' : 'worktree_unavailable' };
  if (s.branch !== ref) return { retain: 'branch_ref_mismatch' };
  if (s.locked || s.prunable || s.junctionOrSymlink) return { retain: 'protected_worktree' };
  if (s.dirty.tracked || s.dirty.untracked || s.dirty.ignored || s.indexFlags.length || s.operationInProgress.length) return { retain: 'dirty_or_operation_in_progress' };
  let endpoint;
  try {
    const urls = git(repo, ['remote', 'get-url', '--push', '--all', remote], true).split(/\r?\n/).filter(Boolean);
    endpoint = validatePushEndpointUrls(urls);
  } catch { return { retain: 'push_endpoint_unsupported_or_ambiguous' }; }
  let published;
  try {
    const lines = git(repo, publicationLookupArgs(endpoint.url, ref), true).split(/\r?\n/);
    const match = lines.map((line) => line.match(/^([a-f0-9]{40,64})\t(.+)$/)).find((m) => m && m[2] === ref);
    published = match?.[1];
  } catch { return { retain: 'ref_not_published_or_remote_unavailable' }; }
  if (!published || published !== s.head) return { retain: 'published_oid_mismatch' };
  const verified = inspectGitWorktree(repo, target, { trustedRef: s.head });
  if (verified.integrated !== true || verified.recoveryUnknown) return { retain: 'recovery_evidence_not_proven' };
  const body = { fields: Object.fromEntries(fields.map((k) => [k, verified[k]])), remote, ref, published, endpointHash: endpoint.endpointHash };
  const fingerprint = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  return { snapshot: verified, published, endpointHash: endpoint.endpointHash, fingerprint };
}

export function runNativeWorktree(argv) {
  const a = parse(argv), state = snapshot(a.root, a.worktree, a.remote, a.ref);
  if (state.retain) return { action: a.action, outcome: 'retained', reason: state.retain };
  if (a.action === 'plan') return { action: 'plan', outcome: 'eligible', worktree: state.snapshot.worktreePath, branch: a.ref, publishedOid: state.published, fingerprint: state.fingerprint };
  if (a.fingerprint !== state.fingerprint) return { action: 'apply', outcome: 'retained', reason: 'plan_fingerprint_mismatch' };
  const again = snapshot(a.root, a.worktree, a.remote, a.ref);
  if (again.retain || again.fingerprint !== a.fingerprint || again.published !== state.published || again.endpointHash !== state.endpointHash) return { action: 'apply', outcome: 'retained', reason: 'observations_changed' };
  const removed = removeGitWorktreeIfUnchanged(a.root, again.snapshot, again.snapshot.head);
  return { action: 'apply', outcome: removed.removed ? 'removed' : 'retained', reason: removed.reason };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(runNativeWorktree(process.argv.slice(2)), null, 2)); }
  catch (error) { console.error(JSON.stringify({ error: error.message === 'usage' ? 'usage' : 'invalid_or_unsafe_request' })); process.exitCode = 2; }
}
