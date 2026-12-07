import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureCandidate } from '../dist/candidate.js';

// The optional legacy file list now checks coverage against the independently enumerated Git diff.
export function candidateDigest(worktree, files, baseRevision) {
  return captureCandidate(worktree, { ...(files ? { declaredFiles: files } : {}), ...(baseRevision ? { baseRevision } : {}) });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length < 3 || process.argv.length > 5) {
    throw new Error('Usage: node scripts/candidate-digest.mjs <git-root> [JSON file containing declared paths] [base-revision]');
  }
  const files = process.argv[3] ? JSON.parse(fs.readFileSync(process.argv[3], 'utf8')) : undefined;
  console.log(JSON.stringify(candidateDigest(process.argv[2], files, process.argv[4]), null, 2));
}
