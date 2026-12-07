import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runNativeWorktree } from '../scripts/haes-native-worktree.mjs';

function git(cwd, ...args) { return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' } }).trim(); }
function fixture(t) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'haes-native-wt-'));
  const repo = path.join(base, 'repo'), remote = path.join(base, 'remote.git'), wt = path.join(base, 'feature');
  mkdirSync(repo); git(repo, 'init', '-b', 'main'); git(repo, 'config', 'user.name', 'HAES Test'); git(repo, 'config', 'user.email', 'haes-test@example.invalid');
  writeFileSync(path.join(repo, 'base.txt'), 'base\n'); git(repo, 'add', 'base.txt'); git(repo, 'commit', '-m', 'base');
  git(base, 'init', '--bare', remote); git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-u', 'origin', 'main'); git(repo, 'worktree', 'add', '-b', 'feature', wt);
  git(repo, 'push', 'origin', 'feature');
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return { repo, wt, args: ['--root', repo, '--worktree', wt, '--remote', 'origin', '--ref', 'refs/heads/feature'] };
}

test('plans and removes an exact clean linked worktree whose OID is published', (t) => {
  const f = fixture(t), plan = runNativeWorktree(['plan', ...f.args]);
  assert.equal(plan.outcome, 'eligible');
  const applied = runNativeWorktree(['apply', ...f.args, '--plan-fingerprint', plan.fingerprint, '--inactive']);
  assert.deepEqual(applied, { action: 'apply', outcome: 'removed', reason: 'removed' });
});

test('retains a worktree when the reviewed plan fingerprint no longer matches', (t) => {
  const f = fixture(t), plan = runNativeWorktree(['plan', ...f.args]);
  const applied = runNativeWorktree(['apply', ...f.args, '--plan-fingerprint', '0'.repeat(64), '--inactive']);
  assert.equal(applied.reason, 'plan_fingerprint_mismatch');
  assert.equal(runNativeWorktree(['plan', ...f.args]).fingerprint, plan.fingerprint);
});

test('retains unpublished and dirty worktrees', (t) => {
  const f = fixture(t);
  git(f.repo, 'push', 'origin', '--delete', 'feature');
  assert.equal(runNativeWorktree(['plan', ...f.args]).outcome, 'retained');
  git(f.repo, 'push', 'origin', 'feature');
  writeFileSync(path.join(f.wt, 'local.txt'), 'uncommitted\n');
  const dirty = runNativeWorktree(['plan', ...f.args]);
  assert.deepEqual(dirty, { action: 'plan', outcome: 'retained', reason: 'dirty_or_operation_in_progress' });
});

test('uses the configured push endpoint instead of the fetch endpoint', (t) => {
  const f = fixture(t), alternate = path.join(path.dirname(f.repo), 'fetch-only.git');
  git(path.dirname(f.repo), 'init', '--bare', alternate);
  git(f.repo, 'remote', 'set-url', 'origin', alternate);
  git(f.repo, 'remote', 'set-url', '--push', 'origin', path.join(path.dirname(f.repo), 'remote.git'));
  assert.equal(runNativeWorktree(['plan', ...f.args]).outcome, 'eligible');
});

test('rejects unsupported ext push endpoints without invoking the helper', (t) => {
  const f = fixture(t);
  git(f.repo, 'remote', 'set-url', 'origin', 'ext::echo UNSAFE_HELPER_EXECUTED');
  const plan = runNativeWorktree(['plan', ...f.args]);
  assert.deepEqual(plan, { action: 'plan', outcome: 'retained', reason: 'push_endpoint_unsupported_or_ambiguous' });
});
