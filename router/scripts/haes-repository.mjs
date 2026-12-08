#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createReviewPlan, prepareReviewedSelection } from './knowledge-bootstrap.mjs';
import { buildGraph, validateGraph } from './knowledge-graph.mjs';
import {
  INDEX, MANIFEST, CONFIG, adoptionManifest, applyJournal, approvalPhrase, decode, encode, file, git, hashPattern,
  historicArtifact, installation, json, locate, manifest, nextHistory, readLedger, readLocal, repositoryRequestTarget, reversePending, saveLedger,
  sessionFile, sessionPattern, sha, textHash, withLock, writeLocal,
} from './repository-adoption-state.mjs';

const choices = ['INIT', 'GLOBAL_ONLY', 'OPT_OUT'];
const maintenance = ['repair', 'update', 'rollback', 'opt-out', 'enable'];
const supported = ['status', 'plan', 'init', 'doctor', 'global-only', 'reset', ...maintenance];
const inspected = [
  'AGENTS.md', 'AGENTS.override.md', INDEX, 'docs/README.md', 'README.md',
  '.agents/skills', '.codex/skills', '.codex/agents', '.codex/config.toml', '.github/workflows',
];

function parse(argv) {
  const [operation, ...args] = argv;
  if (!supported.includes(operation)) throw new Error(`Usage: haes-repository.mjs <${supported.join('|')}> [--root PATH] [--codex-home PATH]`);
  const options = { operation, root: process.cwd(), home: process.env.CODEX_HOME || path.join(os.homedir(), '.codex') };
  const values = new Map([['--root', 'root'], ['--codex-home', 'home'], ['--session', 'session'],
    ['--plan-fingerprint', 'fingerprint'], ['--selection', 'selection'], ['--native-request', 'requestMessage']]);
  const flags = new Map([['--approved', 'manualApproval'], ['--native-approval', 'nativeApproval'], ['--approve-index', 'approveIndex'],
    ['--inspect-native-request', 'inspectRequest'], ['--personal-project', 'personalProject']]);
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (seen.has(key) || (!values.has(key) && !flags.has(key))) throw new Error(`Unknown or repeated argument: ${key}`);
    seen.add(key);
    if (flags.has(key)) options[flags.get(key)] = true;
    else {
      if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`Missing value for ${key}`);
      options[values.get(key)] = args[++i];
    }
  }
  const nativeSession = process.env.CODEX_SESSION_ID || process.env.CODEX_THREAD_ID;
  if (options.session && nativeSession && options.session !== nativeSession) throw new Error('Explicit session disagrees with the native session.');
  options.session ??= nativeSession;
  if (options.session && !sessionPattern.test(options.session)) throw new Error('Native session must be a UUIDv7.');
  if (options.manualApproval && (options.session || options.nativeApproval || options.requestMessage)) throw new Error('Native sessions require verifiable native evidence for repository-level decisions.');
  if (options.approveIndex && (!options.selection || !options.manualApproval)) throw new Error('--approve-index is for manual reviewed index creation.');
  if ((options.selection || options.approveIndex) && operation !== 'init') throw new Error('Index selection applies to init only.');
  if (options.fingerprint && operation !== 'init' && !(operation === 'update' && options.requestMessage)) {
    throw new Error('A plan fingerprint applies to init or to update by native request.');
  }
  if (options.requestMessage && (!nativeSession || !['init', 'update'].includes(operation) ||
      !/^[A-Za-z0-9][A-Za-z0-9_:-]{0,127}$/.test(options.requestMessage) || options.nativeApproval || options.selection || options.approveIndex)) {
    throw new Error('A native request applies to init or update in the active Codex thread, without index selection or other approval flags.');
  }
  if (options.inspectRequest && (operation !== 'plan' || !nativeSession)) {
    throw new Error('Inspect native requests with plan in the active Codex thread.');
  }
  if (options.personalProject && !options.requestMessage && !options.inspectRequest) {
    throw new Error('A personal project attestation requires native request inspection or authorization.');
  }
  return options;
}

function compareVersions(a, b) {
  const right = b.split('.').map(Number);
  return a.split('.').map(Number).map((number, i) => number - right[i]).find(Boolean) ?? 0;
}

function project(ctx, ledger) {
  const diagnostics = [];
  const fingerprints = {};
  const { global } = ctx;
  const inspect = relative => {
    try {
      const data = file(ctx.root, relative);
      fingerprints[relative] = data ? sha(data) : null;
      return data;
    } catch (error) {
      fingerprints[relative] = 'unsafe';
      diagnostics.push({ code: 'unsafe_artifact', path: relative, detail: error.message });
      return null;
    }
  };
  const bytes = inspect(MANIFEST);
  const installed = adoptionManifest(bytes, global);
  const tracked = bytes ? null : adoptionManifest(historicArtifact(ctx, ledger, MANIFEST), global);
  if (bytes && !installed) diagnostics.push({ code: 'invalid_manifest', path: MANIFEST });
  const expected = installed ?? tracked;
  let found = 0;
  const missing = [];
  for (const [relative, digest] of Object.entries({ ...(expected?.files ?? global?.current.hashes),
    ...(expected?.index ? { [INDEX]: expected.index.sha256 } : {}) })) {
    const data = inspect(relative);
    if (!data) missing.push(relative);
    else if (textHash(data) !== digest) diagnostics.push({ code: 'artifact_conflict', path: relative });
    else found++;
  }
  if (expected && global && compareVersions(expected.version, global.version) > 0) {
    diagnostics.push({ code: 'project_version_is_newer', path: MANIFEST });
  }
  let state;
  if (diagnostics.length) state = 'INVALID_INSTALLATION';
  else if (ledger.pending || ((installed || tracked || found) && (!installed || missing.length))) state = 'PARTIALLY_INITIALIZED';
  else if (!installed) state = 'NOT_INITIALIZED';
  else if (global && compareVersions(installed.version, global.version) < 0) state = 'UPDATE_AVAILABLE';
  else state = 'INITIALIZED';
  return { state, expected, diagnostics, fingerprints, missing: installed || tracked || found ? [...(bytes ? [] : [MANIFEST]), ...missing] : [] };
}

function preferences(ctx, session) {
  const persistent = readLocal(ctx, `${ctx.store}/preferences.json`, { optedOut: false, epoch: null });
  const local = session && readLocal(ctx, sessionFile(ctx, session));
  if (typeof persistent?.optedOut !== 'boolean' || (persistent.epoch !== null && typeof persistent.epoch !== 'string') ||
      (local && local.choice !== 'GLOBAL_ONLY')) throw new Error('Invalid local repository adoption preferences.');
  return { ...persistent, choice: local?.choice ?? null };
}

function head(ctx) {
  try { return git(ctx.root, ['rev-parse', '--verify', 'HEAD^{commit}']).toString('utf8').trim(); }
  catch { return null; }
}

function runtimeImport(runtime, name) {
  return import(pathToFileURL(path.join(runtime, 'dist', `${name}.js`)));
}

function challenge(ctx, operation, fingerprint = null) {
  return {
    operation, repositoryId: ctx.repositoryId, worktreeId: ctx.worktreeId, session: ctx.options.session ?? null,
    version: ctx.global?.version ?? null, preferencesEpoch: ctx.preferences.epoch, worktreeEpoch: ctx.ledger.epoch,
    state: ctx.project.state, evidence: ctx.project.fingerprints, head: head(ctx), fingerprint,
  };
}

function phrase(ctx, operation, fingerprint) {
  return approvalPhrase(challenge(ctx, operation, fingerprint));
}

function load(ctx) {
  const ledger = readLedger(ctx);
  const preference = preferences(ctx, ctx.options.session);
  return { ...ctx, ledger, preferences: preference, project: project(ctx, ledger) };
}

function graphStatus(ctx) {
  try {
    const data = file(ctx.root, CONFIG);
    const config = data ? JSON.parse(data.toString('utf8')) : null;
    if (config && (config.knowledgeIndex !== INDEX || config.validateKnowledgeGraph !== 'when-present')) {
      throw new Error('The managed knowledge validation configuration is invalid.');
    }
    const index = config?.knowledgeIndex ?? INDEX;
    if (!file(ctx.root, index)) return { index, state: 'absent', issues: [] };
    const graph = buildGraph({ root: ctx.root, index });
    const issues = validateGraph(graph);
    return { index, state: issues.length ? 'issues' : 'valid', documents: graph.documents.length, issues };
  } catch (error) {
    return { index: INDEX, state: 'issues', issues: [{ code: 'unsafe_or_unreadable_index', detail: error.message }] };
  }
}

async function adoptionBaseline(ctx) {
  const digest = ctx.ledger.baseline;
  if (!digest || !ctx.global || !ctx.options.session) return null;
  const bytes = file(ctx.home, `${ctx.state}/baselines/${digest}.json`);
  if (!bytes || sha(bytes) !== digest) return null;
  const { session, baseRevision, candidateDigest, entries } = JSON.parse(bytes.toString('utf8'));
  if (session !== ctx.options.session || baseRevision !== head(ctx)) return null;
  try {
    const { captureCandidate } = await runtimeImport(ctx.global.runtime, 'candidate');
    if (captureCandidate(ctx.root, { baseRevision }).candidateDigest !== candidateDigest) return null;
  } catch { return null; }
  return { digest, baseRevision, candidateDigest, changedPaths: entries.map(entry => entry.path) };
}

async function status(ctx, operation) {
  const { project: target, preferences: pref, global, ledger } = ctx;
  const state = pref.optedOut ? 'OPTED_OUT' : !global ? 'INVALID_INSTALLATION' : target.state;
  const approvalPhrases = {};
  if (pref.optedOut) approvalPhrases.enable = phrase(ctx, 'enable');
  else {
    approvalPhrases['opt-out'] = phrase(ctx, 'opt-out');
    if (global && ['PARTIALLY_INITIALIZED', 'INVALID_INSTALLATION'].includes(target.state)) approvalPhrases.repair = phrase(ctx, 'repair');
    if (global && target.state === 'UPDATE_AVAILABLE') approvalPhrases.update = phrase(ctx, 'update');
  }
  if (global && (ledger.pending || ledger.history.length)) approvalPhrases.rollback = phrase(ctx, 'rollback');
  return {
    state, projectState: target.state, root: ctx.root, repositoryId: ctx.repositoryId,
    installedVersion: global?.version ?? null, projectVersion: target.expected?.version ?? null,
    choice: pref.choice, choices: state === 'NOT_INITIALIZED' && !pref.choice ? choices : [], approvalPhrases,
    missing: target.missing, diagnostics: [...(ctx.globalError ? [{ code: 'global_installation', detail: ctx.globalError }] : []),
      ...target.diagnostics, ...(ledger.pending ? [{ code: 'interrupted_transaction', operation: ledger.pending.transaction.operation }] : [])],
    adoptionBaseline: await adoptionBaseline(ctx),
    ...(operation === 'doctor' ? { knowledge: graphStatus(ctx) } : {}),
  };
}

function inspectConventions(ctx) {
  return inspected.flatMap(relative => {
    let current = ctx.root, kind;
    try {
      for (const step of relative.split('/')) {
        current = path.join(current, step);
        const entry = fs.lstatSync(current);
        kind = entry.isSymbolicLink() ? 'link' : entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other';
        if (kind === 'link') break;
      }
      return [{ path: relative, kind }];
    } catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return []; throw error; }
  });
}

async function plan(ctx) {
  const knowledge = await createReviewPlan(ctx.root);
  const conventions = inspectConventions(ctx);
  const action = { NOT_INITIALIZED: 'init', UPDATE_AVAILABLE: 'update' }[ctx.project.state] ?? null;
  const planFingerprint = sha(JSON.stringify([ctx.repositoryId, ctx.worktreeId, ctx.global?.version, head(ctx), ctx.ledger.epoch,
    ctx.preferences.epoch, ctx.project.state, ctx.project.fingerprints, knowledge.fingerprint, knowledge.index, conventions,
    ctx.global?.current.hashes, repositoryRequestTarget(ctx.root, false).names]));
  const request = ctx.options.inspectRequest && ctx.global && !ctx.preferences.optedOut && action ?
    await findRequest(ctx, action) : null;
  return { ...(await status(ctx, 'plan')), planFingerprint, knowledge, conventions,
    plannedPaths: [...(ctx.global?.current.assets.keys() ?? []), MANIFEST], optionalReviewedIndex: knowledge.index.state === 'absent' ? INDEX : null,
    approvalPhrase: phrase(ctx, 'init', planFingerprint), approvalPhraseWithIndex: phrase(ctx, 'init with docs/INDEX.md', planFingerprint),
    ...(ctx.options.inspectRequest ? { nativeRequest: request ? { operation: action, messageId: request.observed.messageId, scope: request.scope } : null } : {}) };
}

async function findRequest(ctx, operation, messageId) {
  const { observeRepositoryRequest } = await runtimeImport(ctx.global.runtime, 'repository-authorization');
  return observeRepositoryRequest(ctx.home, ctx.options.session, operation,
    repositoryRequestTarget(ctx.root, Boolean(ctx.options.personalProject)), messageId, ctx.ledger.rolledBackAt);
}

async function authorize(ctx, proof) {
  const { options, global } = ctx;
  if (options.manualApproval) return null;
  if (options.requestMessage) {
    const current = load(ctx);
    const reviewed = await plan(current);
    const rechecked = challenge(current, proof.operation, reviewed.planFingerprint);
    if (approvalPhrase(rechecked) !== approvalPhrase(proof)) {
      throw new Error('Repository adoption state changed during authorization. Review the current plan.');
    }
    const request = await findRequest(ctx, proof.operation, options.requestMessage);
    if (!request) throw new Error('An in-scope native repository request was not observed.');
    return { ...proof, request };
  }
  if (!options.nativeApproval || !options.session) throw new Error('Explicit approval is required for this operation.');
  if (!global) throw new Error('A verified global runtime is required to observe native approval.');
  const { observeApproval } = await runtimeImport(global.runtime, 'approval');
  const observed = await observeApproval(ctx.home, `native:${options.session}`, approvalPhrase(proof));
  if (!observed) throw new Error('Required native user reply was not observed.');
  const rechecked = challenge(load(ctx), proof.operation, proof.fingerprint);
  if (approvalPhrase(rechecked) !== approvalPhrase(proof)) throw new Error('Repository adoption state changed during approval. Review the current state.');
  return proof;
}

function assertVersioned(ctx, relative) {
  try { git(ctx.root, ['check-ignore', '-q', '--no-index', '--', relative]); }
  catch (error) { if (error.status === 1) return; throw error; }
  throw new Error(`Repository rules ignore the managed path: ${relative}`);
}

async function publishBaseline(ctx, before, transaction) {
  if (!before) return null;
  try {
    const { captureCandidate } = await runtimeImport(ctx.global.runtime, 'candidate');
    const after = captureCandidate(ctx.root, { baseRevision: before.baseRevision,
      declaredFiles: transaction.changes.map(change => change.path) });
    if (after.headRevision !== after.baseRevision) return null;
    const prior = new Map(before.manifest.map(entry => [entry.path, entry]));
    const patched = new Set(after.changedFiles);
    if (after.manifest.filter(entry => !patched.has(entry.path)).length !== before.manifest.filter(entry => !patched.has(entry.path)).length ||
        after.manifest.some(entry => !patched.has(entry.path) && JSON.stringify(entry) !== JSON.stringify(prior.get(entry.path)))) return null;
    const entries = after.manifest.filter(entry => after.changedFiles.includes(entry.path));
    if (entries.some(entry => {
      const original = prior.get(entry.path);
      return entry.sha256 !== sha(decode(transaction.changes.find(change => change.path === entry.path).after)) ||
        (original ? entry.indexObject !== original.indexObject || entry.mode !== original.mode : entry.mode !== 'untracked');
    })) return null;
    const receipt = { schema: 'haes.repository.adoption-baseline.v1', worktree: after.worktree, baseRevision: after.baseRevision,
      candidateDigest: after.candidateDigest, session: ctx.options.session, approvalPhrase: approvalPhrase(transaction.approval),
      challenge: transaction.approval, entries };
    const digest = sha(json(receipt));
    writeLocal(ctx, `${ctx.state}/baselines/${digest}.json`, receipt);
    return digest;
  } catch { return null; }
}

async function complete(ctx, transaction, direction, requestChallenge) {
  const challenge = requestChallenge ?? transaction.approval;
  let before;
  if (challenge && !ctx.ledger.pending && direction === 'forward') {
    try {
      const { captureCandidate } = await runtimeImport(ctx.global.runtime, 'candidate');
      const snapshot = captureCandidate(ctx.root);
      if (!snapshot.changedFiles.length && snapshot.headRevision === challenge.head &&
          git(ctx.root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).length === 0) before = snapshot;
    } catch { /* Adoption can also be explicitly requested outside a clean contract checkout. */ }
  }
  if (requestChallenge) transaction = { ...transaction, approval: await authorize(ctx, requestChallenge) };
  const pending = { ...ctx.ledger, pending: { transaction, direction }, epoch: randomUUID(), baseline: null };
  saveLedger(ctx, pending);
  try {
    applyJournal(ctx, transaction, direction);
    if (direction === 'forward' && transaction.changes.some(change => change.path === INDEX) && graphStatus(ctx).state !== 'valid') {
      throw new Error('Generated index failed knowledge graph validation.');
    }
    const baseline = await publishBaseline(ctx, before, transaction);
    const rolledBackAt = direction === 'backward' ? Date.now() : ctx.ledger.rolledBackAt;
    saveLedger(ctx, { history: nextHistory(ctx.ledger, transaction, direction), pending: null, epoch: pending.epoch, baseline, rolledBackAt });
  } catch (error) {
    try {
      applyJournal(ctx, transaction, reversePending(pending));
      saveLedger(ctx, { ...ctx.ledger, pending: null, epoch: pending.epoch });
    } catch {
      throw new Error(`${error.message} The journal still needs attention. Preserve later edits and run doctor.`);
    }
    throw error;
  }
}

async function changeProject(ctx) {
  const { global, project: target, options, ledger } = ctx;
  const { operation } = options;
  if (!global) throw new Error('A valid global HAES installation is required.');
  if (ctx.preferences.optedOut && operation !== 'rollback') throw new Error('Repository is opted out. Enable repository adoption explicitly first.');
  if (operation === 'rollback') {
    const transaction = ledger.pending?.transaction ?? ledger.history.at(-1);
    if (!transaction) return 'NOT_CHANGED';
    await authorize(ctx, challenge(ctx, operation));
    if (ledger.pending?.direction === 'forward') {
      applyJournal(ctx, transaction, 'backward');
      saveLedger(ctx, { ...ledger, pending: null, epoch: randomUUID(), baseline: null, rolledBackAt: Date.now() });
    } else await complete(ctx, transaction, 'backward');
    return 'ROLLED_BACK';
  }
  if (ledger.pending && operation !== 'repair') throw new Error('Interrupted journal requires repair or rollback.');
  if (target.state === 'INITIALIZED' && !ledger.pending) return 'NOT_CHANGED';
  if (operation === 'repair' && ledger.pending) {
    await authorize(ctx, challenge(ctx, operation));
    await complete(ctx, ledger.pending.transaction, ledger.pending.direction);
    return 'REPAIRED';
  }
  if (target.diagnostics.length) throw new Error(`Preserved conflicting paths. Review doctor before proceeding: ${target.diagnostics.map(item => item.path).join(', ')}`);
  const allowed = { init: 'NOT_INITIALIZED', repair: 'PARTIALLY_INITIALIZED', update: 'UPDATE_AVAILABLE' };
  if (target.state !== allowed[operation]) throw new Error(`${operation} does not apply to ${target.state}.`);

  const reviewedPlan = operation === 'init' || options.requestMessage ? await plan(ctx) : null;
  if (reviewedPlan && (!hashPattern.test(options.fingerprint ?? '') || options.fingerprint !== reviewedPlan.planFingerprint)) {
    throw new Error('A current reviewed plan fingerprint is required for repository adoption.');
  }
  if (options.selection && (reviewedPlan.optionalReviewedIndex !== INDEX || (options.manualApproval && !options.approveIndex))) {
    throw new Error('An absent docs/INDEX.md and explicit approval of its exact write are required.');
  }
  const intended = challenge(ctx, options.selection ? 'init with docs/INDEX.md' : operation, reviewedPlan?.planFingerprint);
  const proof = options.requestMessage ? null : await authorize(ctx, intended);
  const version = operation === 'repair' ? target.expected?.version ?? global.version : global.version;
  const versionAssets = global.previous.get(version) ?? global.current;
  const desired = new Map(versionAssets.assets);
  let index = target.expected?.index ?? null;
  let review;
  if (options.selection) {
    const prepared = await prepareReviewedSelection(ctx.root, options.selection);
    if (prepared.plan.fingerprint !== reviewedPlan.knowledge.fingerprint || prepared.plan.index.state !== 'absent') throw new Error('Reviewed index plan changed.');
    const bytes = Buffer.from(prepared.content);
    index = { path: INDEX, sha256: textHash(bytes) };
    review = { selectionDigest: prepared.selectionDigest, indexDigest: index.sha256, planFingerprint: reviewedPlan.planFingerprint };
    desired.set(INDEX, bytes);
  } else if (index && !file(ctx.root, INDEX)) {
    const bytes = historicArtifact(ctx, ledger, INDEX, index.sha256);
    if (!bytes) throw new Error('The managed index is missing and its verified bytes are unavailable. Restore it from reviewed Git history.');
    desired.set(INDEX, bytes);
  }
  desired.set(MANIFEST, json(manifest(version, versionAssets.hashes, index)));
  const changes = [];
  for (const [relative, bytes] of desired) {
    const current = file(ctx.root, relative);
    if (current && textHash(current) === textHash(bytes)) continue;
    if (current) {
      const prior = relative === MANIFEST ? adoptionManifest(current, global)?.version === target.expected?.version :
        target.expected?.files[relative] === textHash(current);
      if (operation !== 'update' || !prior) throw new Error(`Preserved an existing file: ${relative}`);
    }
    assertVersioned(ctx, relative);
    changes.push({ path: relative, before: encode(current), after: encode(bytes) });
  }
  if (!changes.length) return 'NOT_CHANGED';
  await complete(ctx, { operation, changes, ...(proof ? { approval: proof } : {}), ...(review ? { review } : {}) },
    'forward', options.requestMessage ? intended : undefined);
  return { init: 'INITIALIZED', repair: 'REPAIRED', update: 'UPDATED' }[operation];
}

async function run(options) {
  const found = locate(options.root, options.home);
  if (!found) {
    if (['status', 'doctor'].includes(options.operation)) return { state: 'NOT_INITIALIZED', root: null, choices: [], reason: 'NO_GIT_WORKTREE' };
    throw new Error('A Git worktree is required.');
  }
  const ctx = { ...found, options };
  try { ctx.global = installation(ctx); }
  catch (error) { ctx.globalError = error.message; }
  if (['status', 'doctor'].includes(options.operation)) return status(load(ctx), options.operation);
  if (options.operation === 'plan') return plan(load(ctx));
  if (!ctx.global) throw new Error(ctx.globalError);
  if (['global-only', 'reset'].includes(options.operation) && !options.session) {
    throw new Error('A native session is required to change a session choice.');
  }
  if (!['global-only', 'reset'].includes(options.operation) && !options.manualApproval &&
      !((options.nativeApproval || options.requestMessage) && options.session)) {
    throw new Error('Explicit approval is required for this operation.');
  }
  return withLock(ctx, async () => {
    const current = load(ctx);
    const { operation, session } = options;
    let outcome;
    if (['global-only', 'reset'].includes(operation)) {
      writeLocal(ctx, sessionFile(ctx, session), operation === 'reset' ? null : { choice: 'GLOBAL_ONLY' });
      outcome = operation === 'reset' ? 'RESET' : 'GLOBAL_ONLY';
    } else if (['opt-out', 'enable'].includes(operation)) {
      const optedOut = operation === 'opt-out';
      if (current.preferences.optedOut === optedOut) outcome = 'NOT_CHANGED';
      else {
        await authorize(current, challenge(current, operation));
        writeLocal(ctx, `${ctx.store}/preferences.json`, { optedOut, epoch: randomUUID() });
        outcome = optedOut ? 'OPTED_OUT' : 'ENABLED';
      }
    } else outcome = await changeProject(current);
    return { ...(await status(load(ctx), operation)), outcome };
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.stdout.write(`${JSON.stringify(await run(parse(process.argv.slice(2))), null, 2)}\n`); }
  catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
