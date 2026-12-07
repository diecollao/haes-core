import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

export interface CandidateEntry {
  path: string;
  status: 'present' | 'deleted';
  mode: string;
  indexObject?: string;
  executable?: boolean;
  sha256?: string;
}
export interface CandidateSnapshot {
  algorithm: 'sha256-git-worktree-v2';
  worktree: string;
  baseRevision: string;
  headRevision: string;
  candidateDigest: string;
  manifest: CandidateEntry[];
  changedFiles: string[];
}
export interface CandidateOptions {
  baseRevision?: string;
  declaredFiles?: string[];
}
export type CandidateIdentity = Omit<CandidateSnapshot, 'manifest'>;
const sha = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');
const MAX_FILES = 100000;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;

function git(root: string, args: string[]): string {
  const environment = { ...process.env };
  for (const key of Object.keys(environment)) {
    if (key.startsWith('GIT_')) delete environment[key];
  }
  return execFileSync('git', ['-C', root, '--no-optional-locks', '--no-replace-objects',
    '-c', 'core.fsmonitor=false', '-c', 'protocol.allow=never', ...args], {
    encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true,
    timeout: 30000,
    env: { ...environment, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
function safePath(value: string): string {
  if (!value || value.includes('\0') || value.includes('\\') || value.includes(':') || path.isAbsolute(value)) {
    throw new Error('CANDIDATE_UNSAFE_PATH');
  }
  const segments = value.split('/');
  if (segments.some(segment => !segment || segment === '.' || segment === '..' || segment.toLowerCase() === '.git')) {
    throw new Error('CANDIDATE_UNSAFE_PATH');
  }
  if (process.platform === 'win32' && segments.some(segment => /[. ]$/.test(segment) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment))) {
    throw new Error('CANDIDATE_UNSAFE_PATH');
  }
  return value;
}
function regularFile(root: string, file: string): {bytes:Buffer;executable?:boolean} | undefined {
  let cursor = root;
  let executable: boolean | undefined;
  const segments = file.split('/');
  for (const [index, segment] of segments.entries()) {
    cursor = path.join(cursor, segment);
    let stat: fs.Stats;
    try { stat = fs.lstatSync(cursor); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    if (stat.isSymbolicLink()) throw new Error('CANDIDATE_LINK_UNSUPPORTED');
    if (index < segments.length - 1 && !stat.isDirectory()) throw new Error('CANDIDATE_PARENT_NOT_DIRECTORY');
    if (index === segments.length - 1 && (!stat.isFile() || stat.size > MAX_FILE_BYTES)) {
      throw new Error('CANDIDATE_EXPECTED_BOUNDED_REGULAR_FILE');
    }
    if (index === segments.length - 1 && process.platform!=='win32') executable=(stat.mode & 0o111)!==0;
  }
  const bytes=fs.readFileSync(cursor);
  if(bytes.length>MAX_FILE_BYTES)throw new Error('CANDIDATE_EXPECTED_BOUNDED_REGULAR_FILE');
  return {bytes,...(executable===undefined?{}:{executable})};
}
function inventory(root: string, baseRevision: string): Omit<CandidateSnapshot, 'candidateDigest' | 'algorithm'> {
  const headRevision = git(root, ['rev-parse', '--verify', 'HEAD^{commit}']).trim();
  const entries = new Map<string, { mode: string; indexObject?: string }>();
  for (const entry of git(root, ['ls-tree', '-r', '-z', '--full-tree', baseRevision]).split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    const [mode, type] = entry.slice(0, tab).split(' ');
    if (type !== 'blob' || mode === '120000') throw new Error('CANDIDATE_LINK_OR_SUBMODULE_UNSUPPORTED');
    entries.set(safePath(entry.slice(tab + 1)), { mode: mode! });
  }
  for (const entry of git(root, ['ls-files', '-v', '-z']).split('\0').filter(Boolean)) {
    if (entry[0] === 'S' || entry[0] === entry[0]?.toLowerCase()) throw new Error('CANDIDATE_HIDDEN_INDEX_ENTRY');
  }
  for (const entry of git(root, ['ls-files', '--stage', '-z']).split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    const [mode, indexObject, stage] = entry.slice(0, tab).split(' ');
    if (stage !== '0') throw new Error('CANDIDATE_UNMERGED_INDEX');
    if (mode === '120000' || mode === '160000') throw new Error('CANDIDATE_LINK_OR_SUBMODULE_UNSUPPORTED');
    entries.set(safePath(entry.slice(tab + 1)), { mode: mode!, indexObject });
  }
  for (const file of git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)) {
    entries.set(safePath(file), { mode: 'untracked' });
  }
  if (entries.size > MAX_FILES) throw new Error('CANDIDATE_FILE_LIMIT');
  const folded = [...entries.keys()].map(file => process.platform === 'win32' ? file.toLowerCase() : file);
  if (new Set(folded).size !== entries.size) throw new Error('CANDIDATE_PATH_COLLISION');
  let totalBytes = 0;
  const manifest = [...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([file, metadata]): CandidateEntry => {
    const content = regularFile(root, file);
    if (!content) return { path: file, status: 'deleted', ...metadata };
    totalBytes += content.bytes.length;
    if (totalBytes > MAX_TOTAL_BYTES) throw new Error('CANDIDATE_TOTAL_SIZE_LIMIT');
    return { path: file, status: 'present', ...metadata, ...(content.executable===undefined?{}:{executable:content.executable}),sha256:sha(content.bytes) };
  });
  const changedFiles = [...new Set([
    ...git(root, ['diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', baseRevision, '--']).split('\0'),
    ...git(root, ['diff', '--cached', '--no-ext-diff', '--no-renames', '--name-only', '-z', baseRevision, '--']).split('\0'),
    ...git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0'),
  ].filter(Boolean).map(safePath))].sort();
  return { worktree: root, baseRevision, headRevision, manifest, changedFiles };
}

/** Enumerate independently. Ignored untracked files are outside the Git candidate boundary. */
export function captureCandidate(worktree: string, options: CandidateOptions = {}): CandidateSnapshot {
  const root = fs.realpathSync.native(worktree);
  const gitRoot = fs.realpathSync.native(git(root, ['rev-parse', '--show-toplevel']).trim());
  if (path.relative(root, gitRoot) !== '') throw new Error('CANDIDATE_EXACT_GIT_ROOT_REQUIRED');
  const revision = options.baseRevision ?? 'HEAD';
  if (revision.startsWith('-') || /[\r\n\0]/.test(revision)) throw new Error('CANDIDATE_INVALID_BASE');
  const baseRevision = git(root, ['rev-parse', '--verify', `${revision}^{commit}`]).trim();
  const first = inventory(root, baseRevision);
  const second = inventory(root, baseRevision);
  if (JSON.stringify(first) !== JSON.stringify(second)) throw new Error('CANDIDATE_CHANGED_DURING_CAPTURE');
  if (options.declaredFiles) {
    const declared = options.declaredFiles.map(safePath);
    if (new Set(declared).size !== declared.length) throw new Error('CANDIDATE_DUPLICATE_DECLARED_PATH');
    const missing = first.changedFiles.filter(file => !declared.includes(file));
    if (missing.length) throw new Error(`CANDIDATE_OMITTED_FILES: ${missing.join(', ')}`);
    if (declared.some(file => !first.changedFiles.includes(file))) throw new Error('CANDIDATE_EXTRA_DECLARED_FILES');
  }
  // The absolute location is metadata. Equal content in separate worktrees hashes equally.
  const { worktree: _location, ...content } = first;
  return { algorithm: 'sha256-git-worktree-v2', ...first, candidateDigest: sha(JSON.stringify(content)) };
}

/** A cooperative shared filesystem can change after this check. Use an immutable candidate for stronger isolation. */
export function assertCandidateUnchanged(snapshot: CandidateIdentity): CandidateSnapshot {
  if (snapshot.algorithm !== 'sha256-git-worktree-v2') throw new Error('CANDIDATE_UNVERIFIED_ALGORITHM');
  const current = captureCandidate(snapshot.worktree, { baseRevision: snapshot.baseRevision });
  if (current.candidateDigest !== snapshot.candidateDigest) throw new Error('CANDIDATE_DRIFT');
  return current;
}
