import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { captureCandidate, assertCandidateUnchanged } from '../dist/candidate.js';
import { candidateDigest } from '../scripts/candidate-digest-v2.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'haes-candidate-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'core.fsmonitor=false',
    '-c', 'core.hooksPath=NUL', '-c', 'core.attributesFile=NUL', '-c', 'commit.gpgsign=false',
    '-c', 'user.name=Synthetic Fixture', '-c', 'user.email=synthetic@invalid', ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  }).trim();
  git('init');
  fs.writeFileSync(path.join(root, 'feature.txt'), 'one\n');
  fs.writeFileSync(path.join(root, 'stable.txt'), 'stable\n');
  fs.writeFileSync(path.join(root, '.gitignore'), 'ignored.txt\n');
  git('add', '--all');
  git('commit', '-m', 'Synthetic baseline');
  return { root, git, write: (file, contents) => fs.writeFileSync(path.join(root, file), contents) };
}

test('independent inventory finds modified, deleted, staged and untracked files', t => {
  const { root, git, write } = fixture(t);
  write('feature.txt', 'two\n');
  fs.unlinkSync(path.join(root, 'stable.txt'));
  write('new file.txt', 'new\n');
  write('staged.txt', 'staged\n');
  git('add', 'staged.txt');
  const snapshot = captureCandidate(root);
  assert.deepEqual(snapshot.changedFiles, ['feature.txt', 'new file.txt', 'stable.txt', 'staged.txt']);
  assert.equal(snapshot.manifest.find(entry => entry.path === 'stable.txt').status, 'deleted');
  assert.ok(snapshot.manifest.find(entry => entry.path === '.gitignore').sha256);
});

test('caller file omissions and additional files are rejected', t => {
  const { root, write } = fixture(t);
  write('feature.txt', 'two');
  write('hidden-change.txt', 'omitted');
  assert.throws(() => captureCandidate(root, { declaredFiles: ['feature.txt'] }), /CANDIDATE_OMITTED_FILES/);
  assert.throws(() => captureCandidate(root, { declaredFiles: ['feature.txt', 'hidden-change.txt', 'stable.txt'] }), /CANDIDATE_EXTRA_DECLARED_FILES/);
  assert.throws(() => captureCandidate(root, { declaredFiles: ['feature.txt', 'feature.txt'] }), /CANDIDATE_DUPLICATE_DECLARED_PATH/);
});

test('digest is deterministic and independent of declared ordering', t => {
  const { root, write } = fixture(t);
  write('feature.txt', 'two');
  write('new.txt', 'new');
  const a = captureCandidate(root, { declaredFiles: ['feature.txt', 'new.txt'] });
  const b = candidateDigest(root, ['new.txt', 'feature.txt']);
  assert.equal(a.candidateDigest, b.candidateDigest);
  assert.equal(assertCandidateUnchanged(a).candidateDigest, a.candidateDigest);
});

test('compact persisted identity detects drift including an originally unchanged file', t => {
  const { root, write } = fixture(t);
  write('feature.txt', 'two');
  const { manifest, ...identity } = captureCandidate(root);
  write('stable.txt', 'review tampering');
  assert.throws(() => assertCandidateUnchanged(identity), /CANDIDATE_DRIFT/);
});

test('file creation and deletion during review invalidate candidate', t => {
  const { root, write } = fixture(t);
  const beforeCreation = captureCandidate(root);
  write('new.txt', 'new');
  assert.throws(() => assertCandidateUnchanged(beforeCreation), /CANDIDATE_DRIFT/);
  const beforeDeletion = captureCandidate(root);
  fs.unlinkSync(path.join(root, 'new.txt'));
  assert.throws(() => assertCandidateUnchanged(beforeDeletion), /CANDIDATE_DRIFT/);
});

test('staged deletion and a committed change against pinned base are covered', t => {
  const { root, git, write } = fixture(t);
  const baseRevision = git('rev-parse', 'HEAD');
  git('rm', 'stable.txt');
  write('feature.txt', 'committed implementation');
  git('add', 'feature.txt');
  git('commit', '-m', 'Synthetic implementation');
  const snapshot = captureCandidate(root, { baseRevision });
  assert.deepEqual(snapshot.changedFiles, ['feature.txt', 'stable.txt']);
  assert.equal(snapshot.manifest.find(entry => entry.path === 'stable.txt').status, 'deleted');
});

test('index mode changes invalidate the candidate', t => {
  const { root, git } = fixture(t);
  const snapshot = captureCandidate(root);
  git('update-index', '--chmod=+x', 'feature.txt');
  assert.throws(() => assertCandidateUnchanged(snapshot), /CANDIDATE_DRIFT/);
});

test('unsafe declared paths, option injection and subdirectory roots are rejected', t => {
  const { root } = fixture(t);
  for (const file of ['../escape', '/absolute', 'feature.txt:secret', '.git/config', 'a/../b', 'a\\b', 'nul\0path']) {
    assert.throws(() => captureCandidate(root, { declaredFiles: [file] }), /CANDIDATE_UNSAFE_PATH/);
  }
  assert.throws(() => captureCandidate(root, { baseRevision: '--help' }), /CANDIDATE_INVALID_BASE/);
  fs.mkdirSync(path.join(root, 'nested'));
  assert.throws(() => captureCandidate(path.join(root, 'nested')), /CANDIDATE_EXACT_GIT_ROOT_REQUIRED/);
});

test('ignored untracked content is explicitly outside candidate boundary', t => {
  const { root, write } = fixture(t);
  const before = captureCandidate(root);
  write('ignored.txt', 'synthetic ignored output');
  assert.equal(captureCandidate(root).candidateDigest, before.candidateDigest);
  assert.ok(!captureCandidate(root).manifest.some(entry => entry.path === 'ignored.txt'));
});

test('Git fsmonitor and inherited Git directory overrides cannot execute or redirect capture', t => {
  const { root, git } = fixture(t);
  const marker = path.join(root, 'fsmonitor-ran');
  git('config', 'core.fsmonitor', `node -e "require('fs').writeFileSync('${marker.replaceAll('\\', '/')}', 'ran')"`);
  const previous = process.env.GIT_WORK_TREE;
  process.env.GIT_WORK_TREE = path.dirname(root);
  try {
    assert.equal(captureCandidate(root).worktree, fs.realpathSync.native(root));
    assert.equal(fs.existsSync(marker), false);
  } finally {
    if (previous === undefined) delete process.env.GIT_WORK_TREE;
    else process.env.GIT_WORK_TREE = previous;
  }
});

test('linked paths and submodules fail closed', t => {
  const { root, git } = fixture(t);
  git('update-index', '--add', '--cacheinfo', `160000,${git('rev-parse', 'HEAD')},module`);
  assert.throws(() => captureCandidate(root), /CANDIDATE_LINK_OR_SUBMODULE_UNSUPPORTED/);
});

test('symbolic index entries and legacy asserted algorithms are rejected', t => {
  const { root, git } = fixture(t);
  const snapshot = captureCandidate(root);
  assert.throws(() => assertCandidateUnchanged({ ...snapshot, algorithm: 'caller-manifest-v1' }), /CANDIDATE_UNVERIFIED_ALGORITHM/);
  git('update-index', '--add', '--cacheinfo', `120000,${git('hash-object', 'feature.txt')},link`);
  assert.throws(() => captureCandidate(root), /CANDIDATE_LINK_OR_SUBMODULE_UNSUPPORTED/);
});

test('unmerged index is rejected', t => {
  const { root, git } = fixture(t);
  const hash = git('hash-object', 'feature.txt');
  execFileSync('git', ['-C', root, '-c', 'core.fsmonitor=false', 'update-index', '--index-info'], {
    input: `100644 ${hash} 1\tconflict.txt\n100644 ${hash} 2\tconflict.txt\n`, windowsHide: true,
  });
  assert.throws(() => captureCandidate(root), /CANDIDATE_UNMERGED_INDEX/);
});

test('fault injected mutation between the two inventory passes is rejected', t => {
  const { root } = fixture(t);
  const originalRead = fs.readFileSync;
  let injected = false;
  fs.readFileSync = function (file, ...options) {
    const result = originalRead.call(fs, file, ...options);
    if (!injected && path.basename(String(file)) === 'stable.txt') {
      injected = true;
      fs.writeFileSync(file, 'concurrent writer');
    }
    return result;
  };
  try { assert.throws(() => captureCandidate(root), /CANDIDATE_CHANGED_DURING_CAPTURE/); }
  finally { fs.readFileSync = originalRead; }
  assert.equal(injected, true);
});

test('staged content drift is detected even if working files are restored', t => {
  const { root, git, write } = fixture(t);
  write('feature.txt', 'working file');
  const snapshot = captureCandidate(root);
  write('feature.txt', 'different staged payload');
  git('add', 'feature.txt');
  write('feature.txt', 'working file');
  assert.throws(() => assertCandidateUnchanged(snapshot), /CANDIDATE_DRIFT/);
});

test('a staged edit restored in the worktree remains required in candidate file coverage', t => {
  const { root, git, write } = fixture(t);
  write('feature.txt', 'staged payload');
  git('add', 'feature.txt');
  write('feature.txt', 'one\n');
  assert.throws(() => captureCandidate(root, { declaredFiles: [] }), /CANDIDATE_OMITTED_FILES/);
  const snapshot = captureCandidate(root, { declaredFiles: ['feature.txt'] });
  assert.deepEqual(snapshot.changedFiles, ['feature.txt']);

  const { worktree, algorithm, candidateDigest: _currentDigest, ...content } = snapshot;
  const oldContent = { ...content, changedFiles: [] };
  const oldDigest = createHash('sha256').update(JSON.stringify(oldContent)).digest('hex');
  const { manifest: _manifest, ...oldIdentity } = oldContent;
  assert.throws(() => assertCandidateUnchanged({
    worktree, algorithm, candidateDigest: oldDigest, ...oldIdentity,
  }), /CANDIDATE_DRIFT/);
});

test('assume-unchanged and skip-worktree flags cannot conceal omitted changes', t => {
  const { root, git, write } = fixture(t);
  git('update-index', '--assume-unchanged', 'feature.txt');
  write('feature.txt', 'hidden change');
  assert.throws(() => captureCandidate(root), /CANDIDATE_HIDDEN_INDEX_ENTRY/);
  git('update-index', '--no-assume-unchanged', 'feature.txt');
  git('update-index', '--skip-worktree', 'feature.txt');
  assert.throws(() => captureCandidate(root), /CANDIDATE_HIDDEN_INDEX_ENTRY/);
});
