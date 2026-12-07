import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import type { CandidateEntry, CandidateIdentity } from './candidate.js';
import { hash, revision } from './schema.js';

const indexPath = 'docs/INDEX.md';
const paths = [
  '.haes/adoption.json',
  '.haes/config.json',
  '.agents/skills/haes-project-orientation/SKILL.md',
  '.codex/agents/haes_project_explorer.toml',
  indexPath,
] as const;
const entrySchema = z.object({
  path: z.enum(paths),
  status: z.literal('present'),
  mode: z.enum(['untracked', '100644', '100755']),
  indexObject: revision.optional(),
  executable: z.boolean().optional(),
  sha256: hash,
}).strict().refine(entry => (entry.mode === 'untracked') === (entry.indexObject === undefined));
const receiptSchema = z.object({
  schema: z.literal('haes.repository.adoption-baseline.v1'),
  worktree: z.string().max(300).refine(path => isAbsolute(path) && !/[\r\n\0]/.test(path)),
  baseRevision: revision,
  candidateDigest: hash,
  session: z.string().length(36).regex(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
  approvalPhrase: z.string().regex(/^APPROVE HAES (INIT(?: WITH DOCS\/INDEX\.MD)?|REPAIR|UPDATE) [0-9a-f]{16}$/),
  challenge: z.record(z.string(), z.unknown()),
  entries: z.array(entrySchema).min(1).max(paths.length),
}).strict().refine(receipt => {
  const names = new Set(receipt.entries.map(entry => entry.path));
  const approvedIndex = !receipt.approvalPhrase.startsWith('APPROVE HAES INIT ') ||
    receipt.approvalPhrase.startsWith('APPROVE HAES INIT WITH DOCS/INDEX.MD ');
  return names.size === receipt.entries.length && (!names.has(indexPath) || approvedIndex);
});
export type AdoptionBaseline = z.infer<typeof receiptSchema>;
export type VerifyAdoptionEvidence = (
  home: string, digest: string, receipt: AdoptionBaseline,
) => boolean | Promise<boolean>;
const maxReceiptBytes = 16 * 1024;
const evidenceModule = new URL('../scripts/repository-adoption-state.mjs', import.meta.url).href;

export const verifyInstalledAdoptionEvidence: VerifyAdoptionEvidence = async (home, digest, receipt) => {
  const { verifyBaselineEvidence } = await import(evidenceModule) as { verifyBaselineEvidence: VerifyAdoptionEvidence };
  return verifyBaselineEvidence(home, digest, receipt);
};

/** The receipt location is local control-plane state under the effective Codex home. */
export function readAdoptionBaseline(home: string | undefined, digest: string): AdoptionBaseline | undefined {
  if (!home || !isAbsolute(home) || digest.length !== 64 || !/^[0-9a-f]+$/.test(digest)) return;
  try {
    let directory = resolve(home);
    if (!lstatSync(directory).isDirectory()) return;
    for (const component of ['haes-core', 'repositories', 'baselines']) {
      directory = join(directory, component);
      if (!lstatSync(directory).isDirectory()) return;
    }
    const file = join(directory, `${digest}.json`);
    const before = lstatSync(file, { bigint: true });
    if (!before.isFile() || before.size > maxReceiptBytes) return;
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = fstatSync(fd, { bigint: true });
      // Older libuv can expose a wider volume ID for path stats on Windows.
      // Compare the low 32-bit serial shared by both stat APIs, as libuv does now.
      const sameDevice = process.platform === 'win32'
        ? BigInt.asUintN(32, stat.dev) === BigInt.asUintN(32, before.dev)
        : stat.dev === before.dev;
      if (!stat.isFile() || !sameDevice || stat.ino !== before.ino || stat.size > maxReceiptBytes) return;
      const bytes = Buffer.alloc(maxReceiptBytes + 1);
      let length = 0;
      while (length < bytes.length) {
        const count = readSync(fd, bytes, length, bytes.length - length, null);
        if (count === 0) break;
        length += count;
      }
      if (length > maxReceiptBytes) return;
      const content = bytes.subarray(0, length);
      if (createHash('sha256').update(content).digest('hex') !== digest) return;
      const result = receiptSchema.safeParse(JSON.parse(content.toString('utf8')));
      return result.success ? result.data : undefined;
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

export function preservesAdoptionBaseline(
  receipt: AdoptionBaseline,
  candidate: CandidateIdentity,
  manifest: CandidateEntry[],
): boolean {
  if (receipt.worktree !== candidate.worktree || receipt.baseRevision !== candidate.baseRevision) return false;
  return receipt.entries.every(expected => {
    const entry = manifest.find(entry => entry.path === expected.path);
    return candidate.changedFiles.includes(expected.path) &&
      entry?.status === expected.status && entry.mode === expected.mode &&
      entry.indexObject === expected.indexObject && entry.executable === expected.executable &&
      entry.sha256 === expected.sha256;
  });
}
