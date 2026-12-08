import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, type BigIntStats } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { CandidateEntry, CandidateIdentity } from './candidate.js';
import { hash, revision } from './schema.js';
import { observeRepositoryRequest, repositoryRequestEvidenceSchema, type RepositoryRequestTarget } from './repository-authorization.js';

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
  if (Object.hasOwn(receipt.challenge, 'request')) {
    const result = repositoryRequestEvidenceSchema.safeParse(receipt.challenge.request);
    if (!result.success || result.data.observed.threadId !== receipt.session || names.has(indexPath) ||
        (receipt.challenge.operation !== 'init' && receipt.challenge.operation !== 'update') ||
        !hash.safeParse(receipt.challenge.fingerprint).success) return false;
  }
  return names.size === receipt.entries.length && (!names.has(indexPath) || approvedIndex);
});
export type AdoptionBaseline = z.infer<typeof receiptSchema>;
export type VerifyAdoptionEvidence = (
  home: string, digest: string, receipt: AdoptionBaseline,
) => boolean | Promise<boolean>;
const maxReceiptBytes = 16 * 1024;
const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const evidenceModule = new URL('../scripts/repository-adoption-state.mjs', import.meta.url).href;

export const verifyInstalledAdoptionEvidence: VerifyAdoptionEvidence = async (home, digest, receipt) => {
  const { verifyBaselineEvidence } = await import(evidenceModule) as { verifyBaselineEvidence: VerifyAdoptionEvidence };
  return verifyBaselineEvidence(home, digest, receipt);
};

export async function verifyAdoptionRequest(home: string, receipt: AdoptionBaseline) {
  const parsed = repositoryRequestEvidenceSchema.safeParse(receipt.challenge.request);
  const operation = receipt.challenge.operation;
  if (!parsed.success || (operation !== 'init' && operation !== 'update') || parsed.data.observed.threadId !== receipt.session) return false;
  const { repositoryRequestTarget } = await import(evidenceModule) as {
    repositoryRequestTarget: (root: string, personal: boolean) => RepositoryRequestTarget,
  };
  const actual = await observeRepositoryRequest(home, receipt.session, operation,
    repositoryRequestTarget(receipt.worktree, parsed.data.scope === 'personal-projects'), parsed.data.observed.messageId);
  return isDeepStrictEqual(parsed.data, actual);
}

function receiptDirectory(home: string): string | undefined {
  let directory = resolve(home);
  if (!lstatSync(directory).isDirectory()) return;
  for (const component of ['haes-core', 'repositories', 'baselines']) {
    directory = join(directory, component);
    if (!lstatSync(directory).isDirectory()) return;
  }
  return directory;
}

function verifyReopenedReceipt(home: string, file: string, opened: BigIntStats): boolean {
  // The Windows by-name stat can omit the volume serial even on local NTFS.
  // Match two handle stats and verify that the named path still passes its checks.
  if (!opened.dev || !opened.ino || !receiptDirectory(home)) return false;
  const named = lstatSync(file, { bigint: true });
  if (!named.isFile() || named.dev !== 0n || named.ino !== opened.ino || named.size !== opened.size) return false;
  const verificationFd = openSync(file, readFlags);
  try {
    const reopened = fstatSync(verificationFd, { bigint: true });
    if (!reopened.isFile() || reopened.dev !== opened.dev ||
        reopened.ino !== opened.ino || reopened.size !== opened.size || !receiptDirectory(home)) return false;
    const rechecked = lstatSync(file, { bigint: true });
    return rechecked.isFile() && rechecked.dev === named.dev && rechecked.ino === named.ino && rechecked.size === named.size;
  } finally {
    closeSync(verificationFd);
  }
}

/** The receipt location is local control-plane state under the effective Codex home. */
export function readAdoptionBaseline(home: string | undefined, digest: string): AdoptionBaseline | undefined {
  if (!home || !isAbsolute(home) || digest.length !== 64 || !/^[0-9a-f]+$/.test(digest)) return;
  try {
    const directory = receiptDirectory(home);
    if (!directory) return;
    const file = join(directory, `${digest}.json`);
    const before = lstatSync(file, { bigint: true });
    if (!before.isFile() || before.size > maxReceiptBytes) return;
    const fd = openSync(file, readFlags);
    try {
      const stat = fstatSync(fd, { bigint: true });
      if (!stat.isFile() || stat.ino !== before.ino || stat.size > maxReceiptBytes) return;
      if (process.platform === 'win32') {
        if (before.dev === 0n) {
          if (!verifyReopenedReceipt(home, file, stat)) return;
        } else if (BigInt.asUintN(32, stat.dev) !== BigInt.asUintN(32, before.dev)) {
          // Older libuv may expose additional high bits in the named volume ID.
          return;
        }
      } else if (stat.dev !== before.dev) return;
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
