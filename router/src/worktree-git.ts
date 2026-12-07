import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, realpathSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

export type GitWorktreeSnapshot = {
  repoRoot: string;
  commonDir: string;
  gitDir: string | null;
  worktreePath: string;
  fileIdentity: string | null;
  head: string;
  branch: string | null;
  registered: boolean;
  isMain: boolean;
  locked: boolean;
  prunable: boolean;
  junctionOrSymlink: boolean;
  exists: boolean;
  statusDigest: string | null;
  dirty: { tracked: boolean; untracked: boolean; ignored: boolean };
  ignoredFiles: string[];
  integrated: boolean | null;
  indexFlags: string[];
  operationInProgress: string[];
  recoveryOids: string[];
  recoveryDigest: string | null;
  recoveryUnknown: boolean;
};

export type GitCommandRunner = (cwd: string, args: string[]) => Buffer;

/** Shared Managed/Native publication endpoint allowlist. The endpoint itself must never be logged. */
export function validatePushEndpointUrls(urls: string[], platform = process.platform): { url: string; endpointHash: string } {
  const url = urls.length === 1 ? urls[0] : undefined;
  const drivePath = /^[a-z]:[\\/]/i;
  if (!url || !(
    /^(?:https:\/\/[^\s/@]+\/|ssh:\/\/[^\s]+\/|[A-Za-z0-9_.-]+@[A-Za-z0-9.-]+:)/i.test(url)
    || drivePath.test(url) || (platform !== 'win32' && url.startsWith('/'))
  )) throw new Error('WORKTREE_REMOTE_UNVERIFIED');
  return { url, endpointHash: createHash('sha256').update(url).digest('hex') };
}

/** Git arguments for a publication lookup. Ext and all unlisted protocols stay disabled. */
export function publicationLookupArgs(url: string, ref: string): string[] {
  return ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'protocol.ssh.allow=always',
    '-c', 'protocol.file.allow=always', 'ls-remote', '--exit-code', '--refs', '--', url, ref];
}

const runGit: GitCommandRunner = (cwd, args) => {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!/^GIT_/i.test(key) && value !== undefined) env[key] = value;
  Object.assign(env, { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'false' });
  return execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', cwd, ...args], {
  encoding: 'buffer', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  env, timeout: 15_000, maxBuffer: 4 * 1024 * 1024,
  });
};

function text(cwd: string, args: string[], runner: GitCommandRunner): string {
  return runner(cwd, args).toString('utf8').trim();
}
function canon(p: string): string { return path.normalize(realpathSync.native(p)); }
function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function optionalFile(file: string): Buffer | null {
  try { return readFileSync(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}

function collectRecoveryEvidence(gitDir: string): { oids: string[]; digest: string; unknown: boolean } {
  const files = new Map<string, Buffer>();
  let unknown = false;
  const add = (file: string) => {
    try { if (lstatSync(file).isSymbolicLink()) { unknown = true; return; } }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return; }
    const data = optionalFile(file); if (data) files.set(file, data);
  };
  add(path.join(gitDir, 'logs', 'HEAD'));
  add(path.join(gitDir, 'packed-refs'));
  for (const name of ['ORIG_HEAD', 'FETCH_HEAD', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD', 'AUTO_MERGE', 'BISECT_START']) add(path.join(gitDir, name));
  for (const dirName of ['rebase-merge', 'rebase-apply', 'sequencer', 'refs', path.join('logs', 'refs')]) {
    const root = path.join(gitDir, dirName);
    const visit = (dir: string) => {
      let entries;
      try { entries = readdirSync(dir, { withFileTypes: true }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) visit(full);
        else if (ent.isFile()) add(full);
        else if (ent.isSymbolicLink()) unknown = true;
        else unknown = true;
      }
    };
    visit(root);
  }
  const oidSet = new Set<string>();
  for (const data of files.values()) {
    for (const line of data.toString('utf8').split(/\r?\n/)) {
      const candidates = line.match(/\b[0-9a-f]{40}(?:[0-9a-f]{24})?\b/gi) ?? [];
      for (const oid of candidates) if (!/^0+$/.test(oid)) oidSet.add(oid.toLowerCase());
    }
  }
  const hash = createHash('sha256');
  for (const [name, data] of [...files.entries()].sort(([a], [b]) => a.localeCompare(b))) hash.update(name).update('\0').update(data).update('\0');
  hash.update(unknown ? 'unknown' : 'complete');
  return { oids: [...oidSet].sort(), digest: hash.digest('hex'), unknown };
}

export type GitWorktreeListEntry = { path: string; head: string; branch: string | null; locked: boolean; prunable: boolean; bare: boolean };
export function listGitWorktrees(repoRoot: string, runner: GitCommandRunner = runGit): GitWorktreeListEntry[] {
  const root = canon(repoRoot);
  const raw = runner(root, ['worktree', 'list', '--porcelain', '-z']).toString('utf8');
  const out: GitWorktreeListEntry[] = [];
  let item: (GitWorktreeListEntry) | undefined;
  for (const field of raw.split('\0')) {
    const line = field;
    if (!line) { if (item) out.push(item); item = undefined; continue; }
    if (line.startsWith('worktree ')) item = { path: line.slice(9), head: '', branch: null, locked: false, prunable: false, bare: false };
    else if (item && line.startsWith('HEAD ')) item.head = line.slice(5);
    else if (item && line.startsWith('branch ')) item.branch = line.slice(7);
    else if (item && line === 'locked') item.locked = true;
    else if (item && line.startsWith('locked ')) item.locked = true;
    else if (item && line.startsWith('prunable')) item.prunable = true;
    else if (item && line === 'bare') item.bare = true;
  }
  if (item) out.push(item);
  return out;
}

/** Collect Git-only evidence. `trustedRef` must be supplied by a caller that has independently verified it. */
export function inspectGitWorktree(repoRoot: string, worktreePath: string, options: { trustedRef?: string; runner?: GitCommandRunner } = {}): GitWorktreeSnapshot {
  const runner = options.runner ?? runGit;
  const root = canon(repoRoot);
  const commonDir = canon(path.resolve(root, text(root, ['rev-parse', '--git-common-dir'], runner)));
  const requested = path.resolve(worktreePath);
  let exists = false, resolved = requested, junctionOrSymlink = false, fileIdentity: string | null = null, gitDir: string | null = null;
  try {
    const st = lstatSync(requested);
    exists = true;
    junctionOrSymlink = st.isSymbolicLink() || (process.platform === 'win32' && (st as any).isReparsePoint === true);
    resolved = canon(requested);
    fileIdentity = `${st.dev}:${st.ino}:${st.mode}:${st.size}:${st.mtimeMs}`;
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const entries = listGitWorktrees(root, runner);
  const entry = entries.find((x) => samePath(path.resolve(x.path), resolved));
  const anchor = entries[0]?.path ? canon(entries[0].path) : root;
  const isMain = samePath(resolved, root) || samePath(resolved, anchor);
  let head = '', branch: string | null = null, registered = !!entry;
  let trackedDirty = false, untrackedDirty = false, ignoredFiles: string[] = [], status: Buffer | null = null;
  let integrated: boolean | null = null;
  const indexFlags: string[] = [], operationInProgress: string[] = [];
  let recoveryOids: string[] = [], recoveryDigest: string | null = null, recoveryUnknown = false;
  if (exists) {
    const st = lstatSync(requested, { bigint: true });
    fileIdentity = `${st.dev}:${st.ino}:${st.mode}:${st.size}:${st.mtimeNs}`;
  }
  if (exists && registered) {
    gitDir = canon(path.resolve(resolved, text(resolved, ['rev-parse', '--git-dir'], runner)));
    const targetCommon = canon(path.resolve(resolved, text(resolved, ['rev-parse', '--git-common-dir'], runner)));
    if (!samePath(targetCommon, commonDir)) throw new Error('worktree_common_dir_mismatch');
    if (!samePath(gitDir, commonDir)) {
      const adminRoot = canon(path.join(commonDir, 'worktrees'));
      const adminRelative = path.relative(adminRoot, gitDir);
      if (path.isAbsolute(adminRelative) || adminRelative === '..' || adminRelative.startsWith(`..${path.sep}`)) throw new Error('worktree_admin_dir_outside_common_dir');
    }
    const recovery = collectRecoveryEvidence(gitDir);
    recoveryOids = recovery.oids; recoveryDigest = recovery.digest; recoveryUnknown = recovery.unknown;
    head = text(resolved, ['rev-parse', '--verify', 'HEAD^{commit}'], runner);
    try { branch = text(resolved, ['symbolic-ref', '-q', 'HEAD'], runner) || null; } catch { branch = null; }
    status = runner(resolved, ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--ignore-submodules=none']);
    // v2 records: ordinary tracked records begin 1/2/u; '?' records are untracked.
    for (const rec of status.toString('utf8').split('\0')) {
      if (!rec) continue;
      if (rec.startsWith('? ')) untrackedDirty = true;
      else trackedDirty = true;
    }
    ignoredFiles = runner(resolved, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z']).toString('utf8').split('\0').filter(Boolean);
    const indexRecords = runner(resolved, ['ls-files', '-v', '-z']).toString('utf8').split('\0').filter(Boolean);
    for (const rec of indexRecords) {
      const flag = rec.charAt(0);
      if (rec.length > 2 && (flag === 'S' || flag === flag.toLowerCase())) indexFlags.push(rec.slice(2));
    }
    const gitPath = (name: string) => path.resolve(resolved, text(resolved, ['rev-parse', '--git-path', name], runner));
    for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD', 'BISECT_LOG', 'rebase-merge', 'rebase-apply', 'sequencer', 'index.lock', 'HEAD.lock']) {
      try { lstatSync(gitPath(name)); operationInProgress.push(name); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    if (options.trustedRef) {
      try {
        runner(resolved, ['merge-base', '--is-ancestor', 'HEAD', options.trustedRef]);
        integrated = !recoveryUnknown && recoveryOids.every((oid) => {
          try { runner(resolved, ['merge-base', '--is-ancestor', oid, options.trustedRef!]); return true; }
          catch { return false; }
        });
      } catch { integrated = false; }
    }
  }
  return { repoRoot: root, commonDir, gitDir, worktreePath: resolved, fileIdentity, head, branch, registered, isMain,
    locked: entry?.locked ?? false, prunable: entry?.prunable ?? false, junctionOrSymlink, exists,
    statusDigest: status ? createHash('sha256').update(status).update('\0').update(ignoredFiles.join('\0')).update('\0').update(indexFlags.join('\0')).update('\0').update(operationInProgress.join('\0')).update('\0').update(recoveryDigest ?? '').digest('hex') : null,
    dirty: { tracked: trackedDirty, untracked: untrackedDirty, ignored: ignoredFiles.length > 0 }, ignoredFiles, integrated, indexFlags, operationInProgress, recoveryOids, recoveryDigest, recoveryUnknown };
}

/** Remove only when the Git evidence exactly matches the approved snapshot. Never forces. */
export function removeGitWorktreeIfUnchanged(repoRoot: string, expected: GitWorktreeSnapshot, trustedRef: string, runner: GitCommandRunner = runGit): { removed: boolean; reason: string } {
  if (!trustedRef || expected.integrated !== true || expected.recoveryUnknown) return { removed: false, reason: 'trusted_ancestry_not_proven' };
  const now = inspectGitWorktree(repoRoot, expected.worktreePath, { trustedRef, runner });
  const identity = ['repoRoot', 'commonDir', 'gitDir', 'worktreePath', 'fileIdentity', 'head', 'branch', 'registered', 'isMain', 'locked', 'prunable', 'junctionOrSymlink', 'exists', 'statusDigest'] as const;
  if (identity.some((k) => now[k] !== expected[k])) return { removed: false, reason: 'snapshot_changed' };
  if (!now.exists || !now.registered) return { removed: false, reason: 'not_registered' };
  if (now.integrated !== true) return { removed: false, reason: 'trusted_ancestry_not_proven' };
  if (now.isMain || now.locked || now.prunable || now.junctionOrSymlink || !samePath(canon(repoRoot), now.repoRoot) || !samePath(canon(repoRoot), expected.repoRoot)) return { removed: false, reason: 'protected_worktree' };
  if (now.indexFlags.length || now.operationInProgress.length || now.recoveryUnknown) return { removed: false, reason: 'git_operation_or_hidden_index_flags' };
  if (now.dirty.tracked || now.dirty.untracked || now.dirty.ignored) return { removed: false, reason: 'dirty_worktree' };
  try { runner(now.repoRoot, ['worktree', 'remove', '--', now.worktreePath]); return { removed: true, reason: 'removed' }; }
  catch (error) { return { removed: false, reason: `git_remove_failed:${(error as Error).message}` }; }
}
