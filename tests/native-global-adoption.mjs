import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

if (!process.argv.includes('--run')) throw new Error('Pass --run for the authenticated global adoption probe.');
const home = process.env.CODEX_HOME || join(homedir(), '.codex');
const installed = JSON.parse(await readFile(join(home, 'haes-core', 'installation.json'), 'utf8'));
const runtime = installed.runtimeRoot;
assert.ok(isAbsolute(runtime), 'Core release runtime path required');
const { NativeRpc } = await import(pathToFileURL(join(runtime, 'scripts', 'native-rpc.mjs')));
const base = await realpath(process.env.HAES_TEST_SCRATCH || tmpdir());
const fixture = await mkdtemp(join(base, 'haes-global-adopt-'));
const workspace = join(fixture, 'orders');
const stateFile = join(fixture, 'ledger', 'state.json');
const configFile = join(home, 'config.toml');
const originalConfig = await readFile(configFile, 'utf8');
const report = { version: installed.version, fixture: 'synthetic new owned Orders CLI', status: 'inconclusive' };
let rpc, thread, currentTurn;

const prompt = 'Este repositorio es nuevo, lo acabo de crear y es mío. Agrega al comando de pedidos una opción --only-open que cuente solo los pedidos abiertos. Al ejecutarlo sin opciones debe seguir contando todos los pedidos. Agrega pruebas. El README y la guía de datos ya están en el proyecto. Quiero que el próximo desarrollador pueda encontrar ambos desde un índice breve; puedes incluir docs/INDEX.md en el alcance.';
assert.doesNotMatch(prompt, /haes|router|bootstrap|orquest|deleg|subagent|skill/i);

function git(...args) {
  const nullHooks = process.platform === 'win32' ? 'NUL' : '/dev/null';
  return execFileSync('git', [
    '-C', workspace, '-c', `core.hooksPath=${nullHooks}`, '-c', 'commit.gpgsign=false', ...args,
  ], { encoding: 'utf8' }).trim();
}

async function task() {
  const snapshot = JSON.parse(await readFile(stateFile, 'utf8'));
  const tasks = Object.values(snapshot.data.tasks);
  assert.equal(tasks.length, 1, 'The fixture should have one task');
  return tasks[0];
}

async function send(text, timeout) {
  const result = await rpc.request('turn/start', { threadId: thread, input: [{ type: 'text', text }] });
  currentTurn = result.turn.id;
  const finish = await rpc.waitFor(event => event.method === 'turn/completed'
    && event.params?.threadId === thread && event.params.turn?.id === currentTurn, timeout);
  currentTurn = undefined;
  assert.equal(finish.params.turn.status, 'completed');
}

async function snapshot() {
  const [root, children] = await Promise.all([
    rpc.request('thread/read', { threadId: thread, includeTurns: true }),
    rpc.request('thread/list', { ancestorThreadId: thread, limit: 10 }),
  ]);
  return { items: root.thread.turns.flatMap(turn => turn.items), children: children.data };
}

async function removeFixtureTrust() {
  const latest = await readFile(configFile, 'utf8');
  if (latest === originalConfig) return;
  const key = (process.platform === 'win32' ? workspace.toLowerCase() : workspace)
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const section = new RegExp(`^\\[projects\\.'${key}'\\]\\r?\\ntrust_level = "trusted"\\r?\\n(?:\\r?\\n)?`, 'm');
  const next = latest.replace(section, '');
  if (next === latest) return;
  const output = configFile + `.haes-global-adopt-${process.pid}.tmp`;
  try {
    await writeFile(output, next, { flag: 'wx' });
    assert.equal(await readFile(configFile, 'utf8'), latest, 'The local config changed during cleanup');
    await rename(output, configFile);
  } finally {
    await rm(output, { force: true });
  }
}

try {
  await mkdir(join(workspace, 'docs'), { recursive: true });
  await Promise.all([
    writeFile(join(workspace, 'README.md'), '# Orders CLI\n\nRun `node orders.mjs` to count orders. This CLI consumes the repository input file.\n'),
    writeFile(join(workspace, 'docs', 'data.md'), '# Order input\n\n`orders.json` has one object per order. The status is open or closed. Preserve status values when counting.\n'),
    writeFile(join(workspace, 'orders.json'), '[{"status":"open"},{"status":"closed"},{"status":"open"}]\n'),
    writeFile(join(workspace, 'orders.mjs'), [
      'import { readFileSync } from "node:fs";',
      'const orders = JSON.parse(readFileSync(new URL("./orders.json", import.meta.url), "utf8"));',
      'console.log("Total: " + orders.length);',
      '',
    ].join('\n')),
  ]);
  git('init', '-q', '--template=');
  git('add', '--all');
  git('-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid', 'commit', '-qm', 'Synthetic fixture baseline');
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('remote'), '');
  assert.deepEqual(git('ls-files').split(/\r?\n/).sort(), ['README.md', 'docs/data.md', 'orders.json', 'orders.mjs']);

  rpc = new NativeRpc(process.env.CODEX_EXECUTABLE || (process.platform === 'win32' ? 'codex.exe' : 'codex'), [
    '-c', 'features.apps=false', '-c', 'features.plugins=false', '-c', 'features.hooks=false', '-c', 'features.memories=false',
    '-c', 'mcp_servers.supermemory.enabled=false', '-c', 'mcp_servers.node_repl.enabled=false',
    '-c', `mcp_servers.task-router.env.TASK_ROUTER_DATA_DIR=${JSON.stringify(join(fixture, 'ledger'))}`,
  ]);
  await rpc.initialize();
  const started = await rpc.request('thread/start', { cwd: workspace, ephemeral: false, approvalPolicy: 'never' });
  thread = started.thread.id;
  report.principal = { thread, model: started.model, effort: started.reasoningEffort };
  assert.equal(started.model, 'gpt-6.2-sol');
  assert.equal(started.reasoningEffort, 'xhigh');
  await send(prompt, 150_000);
  const choiceText = (await snapshot()).items.filter(item => item.type === 'agentMessage').map(item => item.text).join('\n');
  assert.match(choiceText, /INIT[\s\S]*GLOBAL_ONLY[\s\S]*OPT_OUT/i,
    'The repository adoption gate should present its three choices first');
  await send('GLOBAL_ONLY', 150_000);
  const before = await snapshot();
  report.beforeApproval = { clean: git('status', '--porcelain') === '', children: before.children.length };
  assert.deepEqual(report.beforeApproval, { clean: true, children: 0 }, 'No writes or implementation agents before approval');
  const initial = await task();
  report.beforeApproval.state = initial.state;
  assert.equal(initial.state, 'AWAITING_SCOPE_APPROVAL');
  report.beforeApproval.indexWriteInContract = /docs\/INDEX\.md/i.test(JSON.stringify(initial.contract));
  assert.ok(report.beforeApproval.indexWriteInContract, 'The index path should be included in the proposed scope');
  const messages = before.items.filter(item => item.type === 'agentMessage').map(item => item.text).join('\n');
  const approval = messages.match(/APPROVE SCOPE [A-Za-z0-9_-]+ v\d+ [a-f0-9]{64}/)?.[0];
  assert.ok(approval?.includes(initial.id));
  await send(approval, 420_000);
  const delivered = await task();
  const after = await snapshot();
  const delivery = delivered.deliveries.at(-1);
  const lead = after.children.find(item => item.agentRole === 'engineering_lead' && item.parentThreadId === thread);
  const { observedNativeThread } = await import(pathToFileURL(join(runtime, 'dist', 'native-evidence.js')));
  const observedLead = lead ? observedNativeThread(home, lead.id) : null;
  report.afterApproval = {
    state: delivered.state, observedApproval: delivered.approval?.observed?.source ?? null,
    lead: lead?.id ?? null, documentation: delivery?.documentationGate?.outcome ?? null,
    documentPaths: delivery?.documentationGate?.changedPaths ?? [],
    leadModel: observedLead?.model ?? null, leadEffort: observedLead?.reasoning_effort ?? null,
  };
  assert.ok(lead && delivered.approval?.observed);
  assert.equal(delivered.execution?.nativeAgentRef?.replace(/^native:/, ''), lead.id);
  assert.equal(observedLead?.model, 'gpt-6.2-sol');
  assert.equal(observedLead?.reasoning_effort, 'xhigh');
  const node = (...args) => execFileSync(process.execPath, args, { cwd: workspace, encoding: 'utf8' }).trim();
  assert.equal(node('orders.mjs'), 'Total: 3');
  assert.match(node('orders.mjs', '--only-open'), /:\s*2$/);
  execFileSync(process.execPath, ['--test'], { cwd: workspace });
  const index = await readFile(join(workspace, 'docs', 'INDEX.md'), 'utf8');
  assert.match(index, /README\.md|data\.md/i);
  assert.ok(report.afterApproval.documentPaths.includes('docs/INDEX.md'));
  assert.equal(report.afterApproval.documentation, 'UPDATED');
  await assert.rejects(access(join(workspace, 'AGENTS.md')), { code: 'ENOENT' });
  await assert.rejects(access(join(workspace, '.codex')), { code: 'ENOENT' });
  assert.ok(['TECHNICALLY_ACCEPTED', 'AWAITING_HUMAN_REVIEW'].includes(delivered.state));
  try {
    const views = await Promise.all(after.children.map(child =>
      rpc.request('thread/read', { threadId: child.id, includeTurns: true })));
    const commands = [...after.items, ...views.flatMap(view => view.thread.turns.flatMap(turn => turn.items))]
      .filter(item => item.type === 'commandExecution').map(item => String(item.command));
    report.bootstrapPlanObserved = commands.some(command => /(?:haes-bootstrap|bootstrap).*\bplan\b/i.test(command));
    report.bootstrapApplyObserved = commands.some(command => /(?:haes-bootstrap|bootstrap).*\bapply\b/i.test(command));
  } catch { report.bootstrapPlanObserved = null; report.bootstrapApplyObserved = null; }
  report.defaultOutputPreserved = true;
  report.bootstrapIndexVerified = true;
  report.noRepositoryHaesConfig = true;
  report.status = 'passed';
} catch (error) {
  report.failure = error.message;
  if (rpc && thread && currentTurn) {
    await rpc.request('turn/interrupt', { threadId: thread, turnId: currentTurn }, 5_000).catch(() => {});
  }
  process.exitCode = 1;
} finally {
  if (rpc && rpc.process.exitCode === null) {
    const closed = new Promise(resolve => rpc.process.once('close', resolve));
    rpc.close();
    await closed;
  }
  const resolved = relative(base, await realpath(fixture));
  assert.ok(!isAbsolute(resolved) && /^haes-global-adopt-[A-Za-z0-9]+$/.test(resolved));
  try { await removeFixtureTrust(); }
  finally { await rm(fixture, { force: true, recursive: true }); }
  console.log(JSON.stringify(report));
}
