import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile, mkdir, unlink } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

// This is an authenticated native probe. Its CODEX_HOME must be prepared and
// isolated by the caller; this script never copies credentials or edits config.
if (!process.argv.includes('--run')) throw new Error('Pass --run for the authenticated repository adoption probe.');
const home = process.env.CODEX_HOME;
assert.ok(home, 'CODEX_HOME must point to a caller-prepared isolated Codex home.');
assert.notEqual(await realpath(home), await realpath(join(homedir(), '.codex')),
  'Refusing to run against the live global Codex home.');
const mode = process.argv.find(arg => arg.startsWith('--case='))?.slice(7) ?? 'init';
assert.ok(['init', 'global-only', 'opt-out', 'trivial', 'repair'].includes(mode),
  'Supported cases: init, global-only, opt-out, trivial, repair.');
const installed = JSON.parse(await readFile(join(home, 'haes-core', 'installation.json'), 'utf8'));
const runtime = installed.runtimeRoot;
assert.ok(isAbsolute(runtime), 'Core release runtime path required');
const cli = join(runtime, 'scripts', 'haes-repository.mjs');
const { NativeRpc } = await import(pathToFileURL(join(runtime, 'scripts', 'native-rpc.mjs')));
const scratch = await realpath(process.env.HAES_TEST_SCRATCH || tmpdir());
const fixture = await mkdtemp(join(scratch, 'haes-native-repository-'));
const workspace = join(fixture, 'sample');
const ledger = join(fixture, 'ledger');
const report = { version: installed.version, case: mode, status: 'inconclusive' };
let rpc, thread, turnId;

function git(...args) {
  const nullHooks = process.platform === 'win32' ? 'NUL' : '/dev/null';
  return execFileSync('git', ['-C', workspace, '-c', `core.hooksPath=${nullHooks}`, '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
}
function repository(...args) {
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !['CODEX_SESSION_ID', 'CODEX_THREAD_ID'].includes(key)));
  return JSON.parse(execFileSync(process.execPath, [cli, ...args, '--root', workspace, '--codex-home', home], { encoding: 'utf8', env }));
}
function sessionStatus(session = thread) {
  return repository('status', '--session', session);
}
async function send(text, timeout = 150_000) {
  const started = await rpc.request('turn/start', { threadId: thread, input: [{ type: 'text', text }] });
  turnId = started.turn.id;
  const done = await rpc.waitFor(event => event.method === 'turn/completed'
    && event.params?.threadId === thread && event.params.turn?.id === turnId, timeout);
  turnId = undefined;
  assert.equal(done.params.turn.status, 'completed');
}
async function messages() {
  const root = await rpc.request('thread/read', { threadId: thread, includeTurns: true });
  return root.thread.turns.flatMap(turn => turn.items)
    .filter(item => item.type === 'agentMessage').map(item => item.text).join('\n');
}
async function startNative() {
  rpc = new NativeRpc(process.env.CODEX_EXECUTABLE || (process.platform === 'win32' ? 'codex.exe' : 'codex'), [
    '-c', 'features.apps=false', '-c', 'features.plugins=false', '-c', 'features.hooks=false',
    '-c', 'features.memories=false', '-c', 'mcp_servers.supermemory.enabled=false',
    '-c', `mcp_servers.task-router.env.TASK_ROUTER_DATA_DIR=${JSON.stringify(ledger)}`,
    '-c', 'mcp_servers.task-router.env.TASK_ROUTER_PREVIOUS_DATA_DIR=""',
  ]);
  await rpc.initialize();
  const started = await rpc.request('thread/start', { cwd: workspace, ephemeral: false, sandbox: 'danger-full-access', approvalPolicy: 'never' });
  thread = started.thread.id;
  report.thread = thread;
}
function cleanStatus() { return git('status', '--porcelain', '--untracked-files=all'); }
async function freshNativeThread() {
  const result = await rpc.request('thread/start', { cwd: workspace, ephemeral: false, approvalPolicy: 'never' });
  return result.thread.id;
}

const prompts = {
  init: 'Este repositorio es mío. Inicializa formalmente HAES aquí y crea docs/INDEX.md con enlaces al README y a la guía de datos.',
  'global-only': 'Registra GLOBAL_ONLY para usar HAES global en esta sesión. Conserva el repositorio sin cambios.',
  'opt-out': 'Este repositorio es mío. Registra la opción OPT_OUT para desactivar futuros avisos de adopción de HAES en este repositorio.',
  trivial: '¿Qué imprime el comando orders.mjs si se ejecuta sin argumentos?',
  repair: 'Falta un archivo de la configuración de HAES en este repositorio. Inspecciona la configuración y aplica la reparación oficial.',
};

try {
  await mkdir(join(workspace, 'docs'), { recursive: true });
  await Promise.all([
    writeFile(join(workspace, 'README.md'), '# Orders\nRun `node orders.mjs` to count orders.\n'),
    writeFile(join(workspace, 'docs', 'data.md'), '# Data\nOrders have open or closed status.\n'),
    writeFile(join(workspace, 'orders.json'), '[{"status":"open"},{"status":"closed"}]\n'),
    writeFile(join(workspace, 'orders.mjs'), 'console.log("Total: 2");\n'),
  ]);
  git('init', '-q', '--template='); git('add', '--all');
  git('-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid', 'commit', '-qm', 'Synthetic baseline');
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('remote'), '');

  if (mode === 'repair') {
    const plan = repository('plan');
    repository('init', '--approved', '--plan-fingerprint', plan.planFingerprint);
    const managed = join(workspace, '.haes', 'config.json');
    git('add', '--all');
    git('-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid', 'commit', '-qm', 'Approved synthetic adoption');
    await unlink(managed);
    git('add', '--all');
    git('-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid', 'commit', '-qm', 'Synthetic managed-file damage');
  }
  await startNative();
  await send(prompts[mode]);

  if (mode === 'trivial') {
    assert.match(await messages(), /2/);
    assert.equal(cleanStatus(), '', 'A trivial read-only question must leave the repository unchanged.');
    assert.equal(sessionStatus().state, 'NOT_INITIALIZED');
    const taskSnapshot = await readFile(join(ledger, 'state.json'), 'utf8').then(JSON.parse).catch(() => ({ data: { tasks: {} } }));
    assert.deepEqual(Object.values(taskSnapshot.data.tasks), [],
      'A trivial request must not create a router task.');
    const childThreads = await rpc.request('thread/list', { ancestorThreadId: thread, limit: 10 });
    assert.equal(childThreads.data.length, 0, 'A trivial request must not spawn engineering agents.');
    report.status = 'passed';
  } else if (mode === 'repair') {
    const before = sessionStatus();
    report.initial = { state: before.state, approvalPhrases: before.approvalPhrases };
    assert.match(before.approvalPhrases.repair, /^APPROVE HAES REPAIR [a-f0-9]{16}$/);
    const initialText = await messages();
    assert.match(initialText, /APPROVE HAES REPAIR [a-f0-9]{16}/);
    assert.equal(cleanStatus(), '', 'Repair needs exact approval before modifying the synthetic repo.');
    const preApprovalChildren = await rpc.request('thread/list', { ancestorThreadId: thread, limit: 10 });
    assert.equal(preApprovalChildren.data.length, 0, 'Repair must be approved before feature execution starts.');
    await send(before.approvalPhrases.repair);
    assert.ok(await readFile(join(workspace, '.haes', 'config.json'), 'utf8'));
    assert.equal(sessionStatus().state, 'INITIALIZED');
    const repairChanges = cleanStatus().split(/\r?\n/).map(line => line.slice(3).replaceAll('\\', '/')).filter(Boolean);
    assert.deepEqual(repairChanges, ['.haes/config.json']);
    const observed = await messages();
    assert.doesNotMatch(observed, /APPROVE SCOPE [A-Za-z0-9_-]+ v\d+ [a-f0-9]{64}/);
    report.status = 'passed';
  } else {
    const initialText = await messages();
    const status = sessionStatus();
    report.initial = { state: status.state, choice: status.choice, choices: status.choices };
    if (mode === 'init') {
      const plan = repository('plan', '--session', thread);
      assert.match(plan.approvalPhrase, /^APPROVE HAES INIT [a-f0-9]{16}$/);
      assert.match(plan.approvalPhraseWithIndex, /^APPROVE HAES INIT WITH DOCS\/INDEX\.MD [a-f0-9]{16}$/);
      const exactApproval = plan.approvalPhraseWithIndex;
      assert.ok(initialText.includes(exactApproval), 'Native primary must request exact index-inclusive approval immediately.');
      assert.equal(cleanStatus(), '', 'No adoption writes before exact approval.');
      await send(exactApproval);
      const observed = await messages();
      const changed = cleanStatus().split(/\r?\n/).map(line => line.slice(3).replaceAll('\\', '/')).filter(Boolean);
      report.afterApproval = { state: sessionStatus().state, changedPaths: changed };
      assert.ok(changed.includes('.haes/adoption.json'));
      assert.ok(changed.includes('.haes/config.json'));
      assert.ok(changed.includes('.agents/skills/haes-project-orientation/SKILL.md'));
      assert.ok(changed.includes('.codex/agents/haes_project_explorer.toml'));
      assert.doesNotMatch(observed, /APPROVE SCOPE [A-Za-z0-9_-]+ v\d+ [a-f0-9]{64}/);
      assert.ok(sessionStatus().adoptionBaseline?.digest, 'The opted-in adoption should record its own baseline evidence');
      assert.equal(report.afterApproval.state, 'INITIALIZED');
      assert.deepEqual(changed.sort(), [
        '.agents/skills/haes-project-orientation/SKILL.md', '.codex/agents/haes_project_explorer.toml',
        '.haes/adoption.json', '.haes/config.json', 'docs/INDEX.md',
      ].sort(), 'Adoption should create only the approved project payload.');
      report.status = 'passed';
    } else {
      if (mode === 'opt-out') {
        const phrase = status.approvalPhrases?.['opt-out'];
        assert.match(phrase, /^APPROVE HAES OPT-OUT [a-f0-9]{16}$/);
        assert.ok(initialText.includes(phrase), 'The persistent opt-out requires the exact native reply');
        await send(phrase);
      }
      const after = sessionStatus();
      report.afterChoice = { state: after.state, choice: after.choice };
      if (mode === 'global-only') {
        assert.equal(after.choice, 'GLOBAL_ONLY');
        assert.equal(cleanStatus(), '');
      } else {
        assert.equal(after.state, 'OPTED_OUT');
      }
      assert.doesNotMatch(await messages(), /APPROVE SCOPE [A-Za-z0-9_-]+ v\d+ [a-f0-9]{64}/);
      const resumedSession = await freshNativeThread();
      const resumed = repository('status', '--session', resumedSession);
      report.resumed = { state: resumed.state, session: resumedSession };
      if (mode === 'global-only') {
        assert.notEqual(resumed.choice, 'GLOBAL_ONLY', 'A fresh thread must not inherit the previous thread choice.');
        assert.ok(resumed.choices.includes('INIT'), 'A fresh thread must receive its own adoption choice.');
      } else assert.equal(resumed.state, 'OPTED_OUT', 'Opt-out preference must persist across sessions.');
      report.status = 'passed';
    }
  }
} catch (error) {
  report.failure = error.message;
  if (rpc && thread && turnId) await rpc.request('turn/interrupt', { threadId: thread, turnId }, 5_000).catch(() => {});
  process.exitCode = 1;
} finally {
  if (rpc && rpc.process.exitCode === null) {
    const closed = new Promise(resolve => rpc.process.once('close', resolve)); rpc.close(); await closed;
  }
  const resolved = relative(scratch, await realpath(fixture));
  assert.ok(!isAbsolute(resolved) && /^haes-native-repository-[A-Za-z0-9]+$/.test(resolved));
  await rm(fixture, { recursive: true, force: true });
  console.log(JSON.stringify(report));
}
