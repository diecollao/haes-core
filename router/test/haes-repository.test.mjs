import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readAdoptionBaseline, verifyAdoptionRequest, verifyInstalledAdoptionEvidence } from '../dist/adoption-baseline.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const sourceRoot = path.resolve(here, '..', '..');
const script = path.join(sourceRoot, 'router', 'scripts', 'haes-repository.mjs');
const uuid = '019b0000-0000-7000-8000-000000000001';
const scriptNames = ['haes-repository.mjs', 'repository-adoption-state.mjs', 'repository-adoption-assets.json', 'haes-bootstrap.mjs', 'knowledge-bootstrap.mjs', 'knowledge-graph.mjs'];

async function fixture(t) {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'haes-repository-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'project');
  const home = path.join(temp, 'codex');
  await mkdir(home, { recursive: true });
  await createRepository(root);
  await installFixture(home, '1.2.0');
  return { temp, root, home };
}

async function createRepository(root) {
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, 'README.md'), '# Fixture project\n');
  await writeFile(path.join(root, 'architecture.md'), '# Architecture\nObserved source.\n');
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '--all');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
}

async function installFixture(home, version, nativeRequests = false) {
  const runtime = path.join(home, 'haes-core', 'releases', version, 'router');
  await mkdir(runtime, { recursive: true });
  await writeFile(path.join(runtime, 'package.json'), JSON.stringify({ name: 'decision-task-router', version, type: 'module' }));
  const scripts = path.join(runtime, 'scripts');
  await mkdir(scripts, { recursive: true });
  for (const name of scriptNames) await cp(path.join(sourceRoot, 'router', 'scripts', name), path.join(scripts, name));
  await mkdir(path.join(runtime, 'dist'), { recursive: true });
  const modules = ['candidate.js', 'approval.js', 'desktop-approval.js'];
  if (nativeRequests) {
    modules.push('native-messages.js', 'native-prose.js', 'repository-authorization.js');
    await cp(path.join(sourceRoot, 'router', 'node_modules', 'zod'), path.join(runtime, 'node_modules', 'zod'), {recursive:true});
  }
  for (const name of modules) {
    await cp(path.join(sourceRoot, 'router', 'dist', name), path.join(runtime, 'dist', name));
  }
  const catalogPath = path.join(scripts, 'repository-adoption-assets.json');
  const catalog = JSON.parse(await readFile(catalogPath, 'utf8'));
  const label = version === '1.2.0' ? 'Older fixture' : 'Current fixture';
  catalog.files['.agents/skills/haes-project-orientation/SKILL.md'] = catalog.files['.agents/skills/haes-project-orientation/SKILL.md'].replace('# Project orientation', `# ${label} project orientation`);
  catalog.files['.codex/agents/haes_project_explorer.toml'] = catalog.files['.codex/agents/haes_project_explorer.toml'].replace('name = "haes_project_explorer"', `name = "haes_project_explorer"\n# ${label} role`);
  const catalogBytes = `${JSON.stringify(catalog, null, 2)}\n`;
  await writeFile(catalogPath, catalogBytes);
  const previousInstallation = await readFile(path.join(home, 'haes-core', 'installation.json'), 'utf8').then(JSON.parse).catch(() => null);
  await writeFile(path.join(home, 'haes-core', 'installation.json'), JSON.stringify({
    schema: 'haes-core-installation.v1', version, runtimeRoot: await realpath(runtime),
    repositoryAdoptionAssetsSha256: createHash('sha256').update(catalogBytes).digest('hex'),
    ...(previousInstallation ? { previousInstallation } : {}),
  }));
}

function call(home, root, operation, args = [], nativeThread) {
  const command = [script, operation, '--root', root, '--codex-home', home, ...args];
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !['CODEX_SESSION_ID', 'CODEX_THREAD_ID'].includes(key)));
  if (nativeThread) env.CODEX_SESSION_ID = nativeThread;
  const stdout = execFileSync(process.execPath, command, { encoding: 'utf8', env });
  return JSON.parse(stdout);
}

function fails(home, root, operation, args = [], nativeThread) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !['CODEX_SESSION_ID', 'CODEX_THREAD_ID'].includes(key)));
  if (nativeThread) env.CODEX_SESSION_ID = nativeThread;
  assert.throws(() => execFileSync(process.execPath, [script, operation, '--root', root, '--codex-home', home, ...args], { encoding: 'utf8', env }));
}

test('status gives an explicit choice once per session; global-only is session-scoped', async t => {
  const { home, root } = await fixture(t);
  const initial = call(home, root, 'status', ['--session', uuid]);
  assert.equal(initial.state, 'NOT_INITIALIZED');
  assert.ok(initial.choices.includes('INIT'));
  assert.ok(initial.choices.includes('GLOBAL_ONLY'));
  const result = call(home, root, 'global-only', ['--session', uuid]);
  assert.equal(result.choice, 'GLOBAL_ONLY');
  assert.deepEqual(call(home, root, 'status', ['--session', uuid]).choices, []);
  assert.ok(call(home, root, 'status', ['--session', '019b0000-0000-7000-8000-000000000002']).choices.includes('INIT'));
  assert.equal(call(home, root, 'reset', ['--session', uuid]).choice, null);
  assert.ok(call(home, root, 'status', ['--session', uuid]).choices.includes('INIT'));
  assert.deepEqual((await readdir(root)).filter(name => name !== '.git').sort(), ['README.md', 'architecture.md']);
});

test('opt-out and enable require approval, persist choices without touching the project', async t => {
  const { home, root } = await fixture(t);
  fails(home, root, 'opt-out');
  assert.equal(call(home, root, 'opt-out', ['--approved']).state, 'OPTED_OUT');
  assert.equal(call(home, root, 'status', ['--session', uuid]).choices.length, 0);
  assert.equal(call(home, root, 'enable', ['--approved']).state, 'NOT_INITIALIZED');
  assert.ok(call(home, root, 'status', ['--session', uuid]).choices.includes('INIT'));
  assert.deepEqual((await readdir(root)).filter(name => name !== '.git').sort(), ['README.md', 'architecture.md']);
});

test('init binds explicit approval to a fresh read-only plan and preserves native project files', async t => {
  const { home, root } = await fixture(t);
  const agents = '# Owner instructions\nKeep intact.\n';
  await writeFile(path.join(root, 'AGENTS.md'), agents);
  const before = (await readdir(root)).sort();
  const plan = call(home, root, 'plan');
  assert.equal(typeof plan.planFingerprint, 'string');
  assert.ok(plan.knowledge);
  assert.deepEqual((await readdir(root)).sort(), before);
  fails(home, root, 'init', ['--plan-fingerprint', plan.planFingerprint]);
  fails(home, root, 'init', ['--approved', '--plan-fingerprint', '0'.repeat(64)]);
  const result = call(home, root, 'init', ['--approved', '--plan-fingerprint', plan.planFingerprint]);
  assert.equal(result.state, 'INITIALIZED');
  assert.equal(await readFile(path.join(root, 'AGENTS.md'), 'utf8'), agents);
  const repeat = call(home, root, 'init', ['--approved', '--plan-fingerprint', plan.planFingerprint]);
  assert.equal(repeat.state, 'INITIALIZED');
  assert.equal(await readFile(path.join(root, 'AGENTS.md'), 'utf8'), agents);
});

test('stale plan and pre-existing managed path collision refuse writes', async t => {
  const { home, root } = await fixture(t);
  const stale = call(home, root, 'plan');
  await writeFile(path.join(root, 'architecture.md'), '# Changed after review\n');
  fails(home, root, 'init', ['--approved', '--plan-fingerprint', stale.planFingerprint]);
  assert.equal((await readdir(root)).filter(name => name !== '.git').sort().join(','), 'README.md,architecture.md');

  await mkdir(path.join(root, '.haes'), { recursive: true });
  const collision = '{"ownedByProject":true}\n';
  await writeFile(path.join(root, '.haes', 'config.json'), collision);
  const collisionPlan = call(home, root, 'plan');
  fails(home, root, 'init', ['--approved', '--plan-fingerprint', collisionPlan.planFingerprint]);
  assert.equal(await readFile(path.join(root, '.haes', 'config.json'), 'utf8'), collision);
  assert.equal(await readFile(path.join(root, 'architecture.md'), 'utf8'), '# Changed after review\n');
});

test('unsafe Codex home placement and symlinked managed directories are refused', async t => {
  const { home, root } = await fixture(t);
  fails(root, root, 'status');
  const outside = path.join(path.dirname(root), 'outside');
  await mkdir(outside);
  await mkdir(path.join(root, '.agents'), { recursive: true });
  try {
    await import('node:fs/promises').then(({ symlink }) => symlink(outside, path.join(root, '.agents', 'skills'), 'junction'));
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) return t.skip(`Symlinks unavailable: ${error.code}`);
    throw error;
  }
  const state = call(home, root, 'doctor');
  assert.equal(state.state, 'INVALID_INSTALLATION');
  assert.ok(state.diagnostics.some(item => item.code === 'unsafe_artifact'));
  fails(home, root, 'init', ['--approved', '--plan-fingerprint', call(home, root, 'plan').planFingerprint]);
  assert.deepEqual(await readdir(outside), []);
});

test('subdirectory and linked worktree share repository choice, while separate clone does not', async t => {
  const { home, root } = await fixture(t);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  const linked = path.join(path.dirname(root), 'linked');
  git('worktree', 'add', '-q', '-b', 'linked', linked);
  try {
    const subdir = path.join(root, 'src');
    await mkdir(subdir);
    assert.equal(call(home, subdir, 'opt-out', ['--approved']).state, 'OPTED_OUT');
    assert.equal(call(home, linked, 'status', ['--session', uuid]).state, 'OPTED_OUT');
    fails(subdir, linked, 'status');
  } finally {
    git('worktree', 'remove', linked);
  }
  const clone = path.join(path.dirname(root), 'clone');
  execFileSync('git', ['clone', '-q', root, clone]);
  assert.equal(call(home, clone, 'status', ['--session', uuid]).state, 'NOT_INITIALIZED');
});

test('doctor reports invalid installation and repair restores missing managed assets', async t => {
  const { home, root } = await fixture(t);
  const runtime = path.join(home, 'haes-core', 'releases', '1.2.0', 'router');
  await writeFile(path.join(home, 'haes-core', 'installation.json'), '{bad json');
  assert.equal(call(home, root, 'doctor').state, 'INVALID_INSTALLATION');
  fails(home, root, 'repair');
  await installFixture(home, '1.2.0');
  call(home, root, 'init', ['--approved', '--plan-fingerprint', call(home, root, 'plan').planFingerprint]);
  await rm(path.join(root, '.agents', 'skills', 'haes-project-orientation', 'SKILL.md'));
  assert.equal(call(home, root, 'status').state, 'PARTIALLY_INITIALIZED');
  call(home, root, 'repair', ['--approved']);
  assert.equal(call(home, root, 'status').state, 'INITIALIZED');
  assert.equal(call(home, root, 'status').projectVersion, '1.2.0');
  assert.equal(JSON.parse(await readFile(path.join(runtime, 'package.json'), 'utf8')).version, '1.2.0');
});

test('update and rollback use synthetic versions and preserve user edits to managed files', async t => {
  const { home, root } = await fixture(t);
  const plan = call(home, root, 'plan');
  call(home, root, 'init', ['--approved', '--plan-fingerprint', plan.planFingerprint]);
  const managed = path.join(root, '.haes', 'config.json');
  const originalManaged = await readFile(managed, 'utf8');
  await installFixture(home, '1.3.0');
  const updateStatus = call(home, root, 'status');
  assert.equal(updateStatus.state, 'UPDATE_AVAILABLE', JSON.stringify(updateStatus));
  fails(home, root, 'update');
  call(home, root, 'update', ['--approved']);
  await writeFile(managed, '{"userEdited":true}\n');
  assert.equal(await readFile(managed, 'utf8'), '{"userEdited":true}\n');
  call(home, root, 'rollback', ['--approved']);
  assert.equal(call(home, root, 'status').state, 'INVALID_INSTALLATION');
  assert.equal(await readFile(managed, 'utf8'), '{"userEdited":true}\n');
  await writeFile(managed, originalManaged);
  assert.equal(call(home, root, 'status').state, 'UPDATE_AVAILABLE');
});

test('native authorization binds reviewed index and receipt, then expires after rollback', async t => {
  const { home, root, temp } = await fixture(t);
  const sessionDate = new Date(parseInt(uuid.replaceAll('-', '').slice(0, 12), 16)).toISOString().slice(0, 10);
  const sessionDir = path.join(home, 'sessions', ...sessionDate.split('-'));
  await mkdir(sessionDir, { recursive: true });
  const transcript = path.join(sessionDir, `rollout-${sessionDate}-${uuid}.jsonl`);
  const session = ['--session', uuid];
  const plan = call(home, root, 'plan', session);
  const selection = path.join(temp, 'reviewed.json');
  await writeFile(selection, JSON.stringify({
    schema: 'haes.knowledge-bootstrap.selection.v1', reviewed: true, planFingerprint: plan.knowledge.fingerprint,
    sources: [{ path: 'architecture.md', reason: 'Reviewed evidence for the project glossary.' }],
  }));
  const record = role => writeFile(transcript, [
    { type: 'session_meta', payload: { id: uuid } },
    { type: 'response_item', payload: { role, content: [{ type: 'input_text', text: plan.approvalPhraseWithIndex }] } },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
  await record('assistant');
  const initialize = current => [...session, '--native-approval', '--plan-fingerprint', current.planFingerprint, '--selection', selection];
  fails(home, root, 'init', initialize(plan));
  await record('user');
  const adopted = call(home, root, 'init', initialize(plan));
  const baseline = adopted.adoptionBaseline;
  assert.equal(adopted.state, 'INITIALIZED');
  assert.ok(baseline?.changedPaths.includes('docs/INDEX.md'));
  assert.equal(call(home, root, 'doctor').knowledge.state, 'valid');
  const proof = readAdoptionBaseline(home, baseline.digest);
  assert.equal(await verifyInstalledAdoptionEvidence(home, baseline.digest, proof), true);
  assert.equal(await verifyInstalledAdoptionEvidence(home, baseline.digest, { ...proof, challenge: { ...proof.challenge, worktreeId: 'wrong' } }), false);
  const changed = structuredClone(proof);
  changed.entries.find(entry => entry.path === '.haes/config.json').sha256 = 'a'.repeat(64);
  assert.equal(await verifyInstalledAdoptionEvidence(home, baseline.digest, changed), false);
  assert.equal(call(home, root, 'rollback', ['--approved']).state, 'NOT_INITIALIZED');
  const next = call(home, root, 'plan', session);
  assert.notEqual(next.approvalPhraseWithIndex, plan.approvalPhraseWithIndex);
  fails(home, root, 'init', initialize(next));
  assert.equal(call(home, root, 'status').state, 'NOT_INITIALIZED');
});

test('failed interrupted index repair preserves prior rollback history', async t => {
  const { home, root, temp } = await fixture(t);
  const plan = call(home, root, 'plan');
  const selection = path.join(temp, 'reviewed.json');
  await writeFile(selection, JSON.stringify({
    schema: 'haes.knowledge-bootstrap.selection.v1', reviewed: true, planFingerprint: plan.knowledge.fingerprint,
    sources: [{ path: 'architecture.md', reason: 'Reviewed project documentation.' }],
  }));
  const adopted = call(home, root, 'init', ['--approved', '--plan-fingerprint', plan.planFingerprint, '--approve-index', '--selection', selection]);
  const repositoryStore = path.join(home, 'haes-core', 'repositories', adopted.repositoryId);
  const journal = path.join(repositoryStore, (await readdir(repositoryStore)).find(name => /^[a-f0-9]{64}\.json$/.test(name)));
  const ledger = JSON.parse(await readFile(journal, 'utf8'));
  const indexPath = 'docs/INDEX.md';
  const indexChange = ledger.history[0].changes.find(change => change.path === indexPath);
  await rm(path.join(root, indexPath));
  await rm(path.join(root, 'architecture.md'));
  await writeFile(journal, JSON.stringify({
    ...ledger, pending: { direction: 'forward', transaction: { operation: 'repair', changes: [indexChange] } },
  }));
  fails(home, root, 'repair', ['--approved']);
  const compensated = JSON.parse(await readFile(journal, 'utf8'));
  assert.equal(compensated.pending, null);
  assert.deepEqual(compensated.history, ledger.history);
  assert.equal(call(home, root, 'doctor').state, 'PARTIALLY_INITIALIZED');
});

async function requestTranscript(home, messages, thread = uuid) {
  const date = new Date(parseInt(thread.replaceAll('-', '').slice(0, 12), 16)).toISOString().slice(0, 10);
  const dir = path.join(home, 'sessions', ...date.split('-'));
  await mkdir(dir, {recursive:true});
  const transcript = path.join(dir, 'rollout-' + date + '-' + thread + '.jsonl');
  await writeFile(transcript, [
    {type:'session_meta', payload:{id:thread}},
    ...messages.map(({id, text, role = 'user', kind = 'user.text', at}) => ({
      type:'response_item', timestamp:new Date(at).toISOString(), payload:{type:'message', id, role,
        content:[{type:role === 'user' ? 'input_text' : 'output_text', text}],
        internal_chat_message_metadata_passthrough:{turn_id:'turn-' + id, content_item_kinds:[kind]}},
    })),
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
}

function desktopRequest(home, id, text, at) {
  const db = new DatabaseSync(path.join(home, 'thread_history_1.sqlite'));
  try {
    db.exec('CREATE TABLE IF NOT EXISTS thread_items (thread_id, turn_id, item_id, created_at_ms, rollout_ordinal, item_type, item_json)');
    db.prepare('INSERT INTO thread_items VALUES (?, ?, ?, ?, ?, ?, ?)').run(uuid, 'turn-' + id, id, at, at,
      'userMessage', JSON.stringify({type:'userMessage', id, content:[{type:'text', text}]}));
  } finally { db.close(); }
}

test('one observed Spanish request initializes two personal repos and authorizes a compatible update from a fresh plan', async t => {
  const {temp, root, home} = await fixture(t);
  const second = path.join(temp, 'second');
  await createRepository(second);
  await installFixture(home, '1.3.0', true);
  const at = Date.now() - 5_000;
  const original = {id:'original-request', text:'Como hace poco instalé HAES, que todos mis repositorios personales queden utilizando HAES, queden inicializados.', at};
  const steering = {id:'steering', text:'No te voy a enviar las frases individuales. Haz que la solicitud inicial sea suficiente.', at:at+1};
  await requestTranscript(home, [original, steering]);
  const inspect = ['--inspect-native-request', '--personal-project'];
  const candidate = call(home, root, 'plan', inspect, uuid);
  assert.deepEqual(candidate.nativeRequest, {operation:'init', messageId:original.id, scope:'personal-projects'});
  const request = ['--native-request', original.id, '--personal-project'];
  const apply = plan => [...request, '--plan-fingerprint', plan.planFingerprint];
  fails(home, root, 'init', ['--native-request', original.id, '--plan-fingerprint', candidate.planFingerprint], uuid);
  fails(home, root, 'init', [...apply(candidate), '--session', uuid]);
  fails(home, root, 'init', [...apply(candidate), '--selection', 'reviewed.json'], uuid);
  fails(home, second, 'init', apply(candidate), uuid);
  for (const project of [root, second]) {
    const plan = call(home, project, 'plan', inspect, uuid);
    const adopted = call(home, project, 'init', apply(plan), uuid);
    assert.equal(adopted.outcome, 'INITIALIZED');
    assert.equal(adopted.adoptionBaseline.changedPaths.length, 4);
    const proof = readAdoptionBaseline(home, adopted.adoptionBaseline.digest);
    assert.equal(await verifyAdoptionRequest(home, proof), true);
    assert.equal(await verifyInstalledAdoptionEvidence(home, adopted.adoptionBaseline.digest, proof), true);
    assert.equal(await verifyAdoptionRequest(home, {...proof, session:'019b0000-0000-7000-8000-000000000002'}), false);
    const changed = structuredClone(proof);
    changed.challenge.request.messageDigest = 'a'.repeat(64);
    assert.equal(await verifyAdoptionRequest(home, changed), false);
    assert.equal(await verifyInstalledAdoptionEvidence(home, adopted.adoptionBaseline.digest, changed), false);
    assert.equal(call(home, project, 'doctor').knowledge.state, 'absent');
  }
  execFileSync('git', ['-C', root, 'add', '--all']);
  execFileSync('git', ['-C', root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'HAES artifacts']);
  await installFixture(home, '1.4.0', true);
  const update = call(home, root, 'plan', inspect, uuid);
  assert.deepEqual(update.nativeRequest, {operation:'update', messageId:original.id, scope:'personal-projects'});
  await writeFile(path.join(root, 'README.md'), '# Later edit\n');
  fails(home, root, 'update', apply(update), uuid);
  assert.equal(call(home, root, 'status').state, 'UPDATE_AVAILABLE');
  const updated = call(home, root, 'update', apply(call(home, root, 'plan', inspect, uuid)), uuid);
  assert.equal(updated.outcome, 'UPDATED');
  assert.equal(await readFile(path.join(root, 'README.md'), 'utf8'), '# Later edit\n');
  fails(home, root, 'rollback', request, uuid);
  assert.equal(call(home, root, 'rollback', ['--approved']).outcome, 'ROLLED_BACK');
  const afterRollback = call(home, root, 'plan', inspect, uuid);
  assert.equal(afterRollback.nativeRequest, null);
  fails(home, root, 'update', apply(afterRollback), uuid);
  const secondRequest = {...original, id:'new-request', at:Date.now()};
  await requestTranscript(home, [original, steering, secondRequest]);
  assert.equal(call(home, root, 'plan', inspect, uuid).nativeRequest.messageId, secondRequest.id);
});

test('named requests authorize the listed destinations and require verifiable native events', async t => {
  const {temp, root, home} = await fixture(t);
  const second = path.join(temp, 'alternate-checkout');
  await createRepository(second);
  execFileSync('git', ['-C', second, 'remote', 'add', 'origin', 'https://example.test/owner/another.git']);
  await installFixture(home, '1.3.0', true);
  const at = Date.now() - 5_000;
  const inspect = ['--inspect-native-request'];
  const cases = [
    {text:'Initialize HAES in project.', role:'assistant'},
    {text:'Initialize HAES in project.', kind:'environment_context'},
    {text:'Example: Initialize HAES in project.'},
    {text:'Quote: "Y que todos mis proyectos personales queden utilizando HAES, queden inicializados."'},
    {text:'"Initialize HAES in project."'},
    {text:'Initialize HAES in unlisted, then publish project.'},
    {text:'Initialize HAES in unlisted (for example project).'},
    {text:'Initialize HAES in another-owner/project.'},
    {text:'Only plan. Initialize HAES in project.'},
    {text:'Initialize HAES in project if needed, only if I approve.'},
    {text:'Do not initialize HAES in project.'},
    {text:'No quiero que todos mis proyectos personales queden utilizando HAES, queden inicializados.'},
    {text:'¿Es buena idea que todos mis proyectos personales queden utilizando HAES, queden inicializados?'},
    {text:'Si falla el build, quiero que todos mis proyectos personales queden utilizando HAES, queden inicializados.'},
    {text:'Ensure all my personal projects use HAES after I approve.'},
    {text:'Initialize HAES in project.', at:at - 25 * 60 * 60 * 1000},
    {text:'Initialize HAES in all my personal projects except project.'},
  ];
  for (const item of cases) {
    await requestTranscript(home, [{id:'evidence', at, ...item}]);
    assert.equal(call(home, root, 'plan', [...inspect, '--personal-project'], uuid).nativeRequest, null, item.text);
  }
  const request = {id:'real-list', text:'Please initialize HAES in project and owner/another.', at};
  await requestTranscript(home, [request]);
  assert.equal(call(home, root, 'plan', inspect, '019b0000-0000-7000-8000-000000000002').nativeRequest, null);
  for (const project of [root, second]) {
    const plan = call(home, project, 'plan', inspect, uuid);
    assert.deepEqual(plan.nativeRequest, {operation:'init', messageId:request.id, scope:'named-repository'});
    assert.equal(call(home, project, 'init', ['--native-request', request.id, '--plan-fingerprint', plan.planFingerprint], uuid).state, 'INITIALIZED');
  }
});

test('a later revocation in either native store prevents reuse of otherwise valid repository evidence', async t => {
  const {root, home} = await fixture(t);
  await installFixture(home, '1.3.0', true);
  const at = Date.now() - 5_000;
  const original = {id:'original', text:'Inicializa HAES en project.', at};
  const inspect = ['--inspect-native-request'];
  const revoked = [
    'No inicialices estos repositorios.',
    'No lo inicialices todavía.',
    'Stop now.',
    'Cancel that.',
    'Espera, no lo hagas.',
    'No quiero que inicialices HAES.',
    'No quiero que todos mis proyectos personales queden utilizando HAES, queden inicializados.',
    "I don't want you to initialize HAES.",
  ];
  await requestTranscript(home, [original]);
  const plan = call(home, root, 'plan', inspect, uuid);
  const apply = ['--native-request', original.id, '--plan-fingerprint', plan.planFingerprint];
  for (const text of revoked) {
    await requestTranscript(home, [original, {id:'revocation', text, at:at+1}]);
    assert.equal(call(home, root, 'plan', inspect, uuid).nativeRequest, null, text);
    fails(home, root, 'init', apply, uuid);
  }
  const broad = {id:'original', text:'Initialize HAES in all my personal projects.', at};
  for (const text of ['Only initialize HAES in alternate.', 'Just initialize HAES in alternate.',
    'Solo inicializa HAES en alternate.', 'Only alternate.']) {
    await requestTranscript(home, [broad, {id:'restricted', text, at:at+1}]);
    assert.equal(call(home, root, 'plan', [...inspect, '--personal-project'], uuid).nativeRequest, null, text);
  }
  await requestTranscript(home, [broad, {id:'focused', text:'Only initialize HAES in project.', at:at+1}]);
  assert.deepEqual(call(home, root, 'plan', inspect, uuid).nativeRequest,
    {operation:'init', messageId:'focused', scope:'named-repository'});
  await requestTranscript(home, [original]);
  desktopRequest(home, 'desktop-only', 'No inicialices estos repositorios.', at+2);
  assert.equal(call(home, root, 'plan', inspect, uuid).nativeRequest, null);
  fails(home, root, 'init', apply, uuid);
  assert.equal(call(home, root, 'status').state, 'NOT_INITIALIZED');
});
