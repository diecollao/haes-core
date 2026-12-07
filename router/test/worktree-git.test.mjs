import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectGitWorktree, listGitWorktrees, removeGitWorktreeIfUnchanged } from '../dist/worktree-git.js';

function git(cwd, ...args) { return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' } }).trim(); }
function fixture(t) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'haes-wt-'));
  const repo = path.join(base, 'repo'); mkdirSync(repo);
  git(repo, 'init', '-b', 'main'); git(repo, 'config', 'user.name', 'HAES Test'); git(repo, 'config', 'user.email', 'haes-test@example.invalid');
  writeFileSync(path.join(repo, 'tracked.txt'), 'fixture\n'); git(repo, 'add', 'tracked.txt'); git(repo, 'commit', '-m', 'fixture');
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return { base, repo };
}

test('enumerates exact registered worktrees and detects clean integrated candidate', (t) => {
  const { base, repo } = fixture(t), wt = path.join(base, 'feature');
  git(repo, 'worktree', 'add', wt, '-b', 'feature');
  const entries = listGitWorktrees(repo);
  assert.equal(entries.length, 2);
  const snap = inspectGitWorktree(repo, wt, { trustedRef: 'refs/heads/main' });
  assert.equal(snap.registered, true); assert.equal(snap.isMain, false); assert.equal(snap.integrated, true);
  assert.deepEqual(snap.dirty, { tracked: false, untracked: false, ignored: false });
});

test('reports missing/orphan path and unintegrated commit conservatively', (t) => {
  const { base, repo } = fixture(t), wt = path.join(base, 'feature');
  git(repo, 'worktree', 'add', '-b', 'feature', wt);
  writeFileSync(path.join(wt, 'new.txt'), 'new\n'); git(wt, 'add', 'new.txt'); git(wt, 'commit', '-m', 'ahead');
  assert.equal(inspectGitWorktree(repo, wt, { trustedRef: 'refs/heads/main' }).integrated, false);
  const missing = inspectGitWorktree(repo, path.join(base, 'missing'));
  assert.equal(missing.exists, false); assert.equal(missing.registered, false);
});

test('detects staged, untracked, and ignored content', (t) => {
  const { base, repo } = fixture(t), wt = path.join(base, 'feature');
  git(repo, 'worktree', 'add', wt, '-b', 'feature');
  writeFileSync(path.join(wt, 'tracked.txt'), 'changed\n');
  writeFileSync(path.join(wt, 'untracked.txt'), 'new\n');
  writeFileSync(path.join(wt, '.gitignore'), 'secret-cache/\n'); mkdirSync(path.join(wt, 'secret-cache')); writeFileSync(path.join(wt, 'secret-cache', 'artifact'), 'private\n');
  const snap = inspectGitWorktree(repo, wt);
  assert.equal(snap.dirty.tracked, true); assert.equal(snap.dirty.untracked, true); assert.equal(snap.dirty.ignored, true);
  assert.deepEqual(snap.ignoredFiles, ['secret-cache/artifact']);
});

test('rejects snapshot drift and safely removes only unchanged clean temporary fixture', (t) => {
  const { base, repo } = fixture(t), wt = path.join(base, 'feature');
  git(repo, 'worktree', 'add', wt, '-b', 'feature');
  const before = inspectGitWorktree(repo, wt, { trustedRef: 'refs/heads/main' });
  writeFileSync(path.join(wt, 'local.txt'), 'changed after inspection');
  assert.deepEqual(removeGitWorktreeIfUnchanged(repo, before, 'refs/heads/main'), { removed: false, reason: 'snapshot_changed' });
  rmSync(path.join(wt, 'local.txt'));
  const fresh = inspectGitWorktree(repo, wt, { trustedRef: 'refs/heads/main' });
  assert.deepEqual(removeGitWorktreeIfUnchanged(repo, fresh, 'refs/heads/main'), { removed: true, reason: 'removed' });
  assert.equal(listGitWorktrees(repo).length, 1);
});

test('protects main worktree and does not force cleanup', (t) => {
  const { repo } = fixture(t), main = inspectGitWorktree(repo, repo, { trustedRef: 'refs/heads/main' });
  assert.equal(main.isMain, true);
  assert.deepEqual(removeGitWorktreeIfUnchanged(repo, main, 'refs/heads/main'), { removed: false, reason: 'protected_worktree' });
});

test('blocks hidden index flags even when ordinary status is clean', (t) => {
  const { base, repo } = fixture(t), wt = path.join(base, 'feature');
  git(repo, 'worktree', 'add', wt, '-b', 'feature');
  git(wt, 'update-index', '--assume-unchanged', 'tracked.txt');
  const snap = inspectGitWorktree(repo, wt, { trustedRef: 'refs/heads/main' });
  assert.deepEqual(snap.dirty, { tracked: false, untracked: false, ignored: false });
  assert.deepEqual(snap.indexFlags, ['tracked.txt']);
  assert.deepEqual(removeGitWorktreeIfUnchanged(repo, snap, 'refs/heads/main'), { removed: false, reason: 'git_operation_or_hidden_index_flags' });
});

test('rejects detached clean HEAD when its private HEAD reflog retains an unpublished commit', (t) => {
  const { base, repo } = fixture(t), wt = path.join(base, 'detached');
  git(repo, 'worktree', 'add', '--detach', wt, 'refs/heads/main');
  writeFileSync(path.join(wt, 'private.txt'), 'unpublished commit\n');
  git(wt, 'add', 'private.txt'); git(wt, 'commit', '-m', 'unpublished recovery commit');
  const unpublished = git(wt, 'rev-parse', 'HEAD');
  git(wt, 'reset', '--hard', 'refs/heads/main');
  const snap = inspectGitWorktree(repo, wt, { trustedRef: 'refs/heads/main' });
  assert.equal(snap.head, git(repo, 'rev-parse', 'refs/heads/main'));
  assert.equal(snap.integrated, false);
  assert.ok(snap.recoveryOids.includes(unpublished));
  assert.ok(snap.recoveryDigest);
});
