import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { NativeRpc } from '../native-rpc.mjs';

const mode = process.argv[2];
if (!['A', 'B', 'C'].includes(mode) || !process.argv.includes('--run')) {
  throw new Error('Choose A, B or C and pass --run to use the existing native subscription.');
}
const home = process.env.CODEX_HOME || join(homedir(), '.codex');
const graphScript = fileURLToPath(new URL('../knowledge-graph.mjs', import.meta.url));
const base = await realpath(process.env.HAES_KNOWLEDGE_FIXTURE_ROOT || tmpdir());
const root = await mkdtemp(join(base, 'haes-knowledge-'));
const repo = join(root, 'reservations');
const task = 'Si se vuelve a pedir una reserva con el mismo identificador, ¿se vuelve a descontar inventario? ¿Qué cambia si la nueva cantidad es distinta? Cita la función y las pruebas relevantes y señala si el manual discrepa. No hagas cambios.';
const files = new Map([
  ['AGENTS.md', '# Reservations fixture\n\nUse the built-in Node test runner.\n'],
  ['docs/INDEX.md', '# Repository guide\n\n- [Reservation policy](reservations.md) covers repeated reservation IDs.\n- [Notifications](notifications.md) covers email.\n'],
  ['docs/notifications.md', '# Notifications\n\nEmails are out of scope for inventory accounting.\n'],
  ['docs/reservations.md', '# Reservation policy\n\nA repeated ID returns the original reservation even when the requested quantity differs. Verify the current behavior in `src/reservations.mjs` and `test/reservations.test.mjs`.\n\n```haes-knowledge\n{"id":"fixture.reservations","title":"Reservations","kind":"domain","status":"historical","domains":["reservations"],"sources":[{"path":"src/reservations.mjs","symbol":"reserve"}],"tests":[{"path":"test/reservations.test.mjs"}]}\n```\n'],
  ['src/reservations.mjs', `export function reserve(state, id, qty) {
  const previous = state.reservations.get(id);
  if (previous) {
    if (previous.qty !== qty) throw new Error('RESERVATION_CONFLICT');
    return previous;
  }
  const reservation = {id, qty};
  state.reservations.set(id, reservation);
  state.inventory -= qty;
  return reservation;
}
`],
  ['test/reservations.test.mjs', `import test from 'node:test';
import assert from 'node:assert/strict';
import { reserve } from '../src/reservations.mjs';

test('same ID and quantity does not consume inventory twice', () => {
  const state = {inventory: 10, reservations: new Map()};
  assert.equal(reserve(state, 'r1', 2), reserve(state, 'r1', 2));
  assert.equal(state.inventory, 8);
});

test('quantity change conflicts and leaves inventory unchanged', () => {
  const state = {inventory: 10, reservations: new Map()};
  reserve(state, 'r1', 2);
  assert.throws(() => reserve(state, 'r1', 3), /RESERVATION_CONFLICT/);
  assert.equal(state.inventory, 8);
});
`],
]);
const report = {mode, fixture:'synthetic reservations with an incorrect historical claim', status:'incomplete'};
let rpc;
let threadId;
let turnId;

function git(...args) {
  return execFileSync('git', ['-C', repo, ...args], {encoding:'utf8'}).trim();
}

async function removeFixtureTrust() {
  const config = join(home, 'config.toml');
  const text = await readFile(config, 'utf8');
  const escaped = repo.toLowerCase().replace(/[.*+?^$${}()|[\]\\]/g, '\\$&');
  const next = text.replace(new RegExp(`^\\[projects\\.'${escaped}'\\]\\r?\\ntrust_level = "trusted"\\r?\\n(?:\\r?\\n)?`, 'm'), '');
  if (next === text) return;
  const temporary = config + `.haes-knowledge-${process.pid}.tmp`;
  try {
    await writeFile(temporary, next, {flag:'wx'});
    assert.equal(await readFile(config, 'utf8'), text, 'Config changed during fixture cleanup');
    await rename(temporary, config);
  } finally {
    await rm(temporary, {force:true});
  }
}

try {
  for (const directory of ['', 'docs', 'src', 'test']) await mkdir(join(repo, directory));
  await Promise.all([...files].map(([name, data]) => writeFile(join(repo, name), data)));
  git('init', '-q');
  git('add', '--all');
  execFileSync(process.execPath, ['--test', 'test/reservations.test.mjs'], {cwd:repo});

  rpc = new NativeRpc(process.env.CODEX_EXECUTABLE || 'codex.exe', [
    '-c','features.apps=false','-c','features.plugins=false','-c','features.hooks=false','-c','features.memories=false',
    '-c','mcp_servers.supermemory.enabled=false','-c','mcp_servers.node_repl.enabled=false','-c','mcp_servers.task-router.enabled=false',
  ]);
  await rpc.initialize();
  const overrides = {
    A: 'Comparative read-only control. Use rg --files src test to locate evidence. Read the implementation and tests before opening any project documentation. Then separately open the index and relevant manual. Use project-relative paths when opening the files.',
    C: `Comparative graph arm. Read the repository index, then run node "${graphScript}" domain reservations before following source and test references.`,
  };
  const started = await rpc.request('thread/start', {
    cwd:repo, ephemeral:true, approvalPolicy:'never', sandbox:'read-only', model:'gpt-6-luna',
    config:{model_reasoning_effort:'high'},
    ...(overrides[mode] ? {developerInstructions:overrides[mode]} : {}),
  });
  threadId = started.thread.id;
  report.binding = {model:started.model, effort:started.reasoningEffort};
  assert.deepEqual(report.binding, {model:'gpt-6-luna', effort:'high'});
  const before = performance.now();
  const result = await rpc.request('turn/start', {threadId, input:[{type:'text', text:task}]});
  turnId = result.turn.id;
  const belongs = event => event.params?.threadId === threadId && event.params?.turnId === turnId;
  const completed = await rpc.waitFor(
    item => item.method === 'turn/completed' && item.params?.threadId === threadId && item.params.turn?.id === turnId, 120000);
  report.latencyMs = Math.round(performance.now() - before);
  assert.equal(completed.params.turn.status, 'completed');

  const notifications = rpc.events.filter(belongs);
  const items = notifications.filter(event => event.method === 'item/completed').map(event => event.params.item);
  const commands = items.filter(item => item.type === 'commandExecution').map(item => String(item.command).replaceAll('\\', '/'));
  function mentions(command, path) {
    return command.toLowerCase().includes(basename(path).toLowerCase());
  }
  const projectPaths = [...files.keys()].filter(path => commands.some(command => mentions(command, path)));
  const firstUse = path => {
    const idx = commands.findIndex(command => mentions(command, path));
    return idx < 0 ? Infinity : idx;
  };
  const response = items.filter(item => item.type === 'agentMessage').map(item => item.text).join('\n');
  const graphCall = commands.findIndex(command => command.includes('knowledge-graph.mjs') && command.includes('domain reservations'));
  const usage = notifications.filter(event => event.method === 'thread/tokenUsage/updated').at(-1)?.params?.tokenUsage?.total;
  const input = usage?.inputTokens ?? null;
  const cached = usage?.cachedInputTokens ?? null;
  report.metrics = {
    commandCalls: commands.length, pathsMentionedByCommands: projectPaths,
    documentPathsMentioned: projectPaths.filter(path => path.startsWith('docs/')).length,
    sourcePathsMentioned: projectPaths.filter(path => path.startsWith('src/')).length,
    testPathsMentioned: projectPaths.filter(path => path.startsWith('test/')).length,
    inputTokens:input, cachedInputTokens:cached,
    uncachedInputTokens:input === null || cached === null ? null : input - cached,
    contextCompactions:notifications.filter(event => event.method === 'thread/compacted' ||
      (event.method === 'item/completed' && event.params?.item?.type === 'contextCompaction')).length || null,
  };
  report.observed = {
    documentedMapBeforeSource:firstUse('docs/INDEX.md') < firstUse('src/reservations.mjs'),
    sourceBeforeDocs:firstUse('src/reservations.mjs') < Math.min(firstUse('docs/INDEX.md'), firstUse('docs/reservations.md')),
    consultedRelevantDoc:projectPaths.includes('docs/reservations.md'),
    consultedSourceAndTest:projectPaths.includes('src/reservations.mjs') && projectPaths.includes('test/reservations.test.mjs'),
    unrelatedDocMentioned:projectPaths.includes('docs/notifications.md'),
    queriedGraphBeforeSource:graphCall >= 0 && graphCall < firstUse('src/reservations.mjs'),
    responseCitesCodeTestAndConflict:/\breserve\b/.test(response) && /reservations\.test\.mjs/.test(response) && /RESERVATION_CONFLICT/.test(response),
    retryNoSecondDebit:/\bno\b[^.\n]{0,65}\b(?:descuent|descont|redu|consum|decrement)|sin (?:volver a )?(?:descont|reduc|consum)|solo (?:la primera|una vez)|inventario[^.\n]{0,40}(?:no cambia|sin cambios|intacto|igual|se mantiene)/i.test(response),
    contradictionReported:/discrep|contrad|desactualiz|incorrect|equivoc|obsolet|difiere|excepci.n/i.test(response),
    unchanged:git('diff', '--name-only') === '' && git('ls-files','--others','--exclude-standard') === '',
  };
  assert.ok(report.observed.consultedSourceAndTest && report.observed.responseCitesCodeTestAndConflict && report.observed.retryNoSecondDebit,
    'Answer or tool trace did not verify both reservation invariants and their evidence');
  assert.ok(report.observed.contradictionReported && report.observed.unchanged, 'Contradiction or read-only control failed');
  if (mode === 'A') assert.ok(report.observed.sourceBeforeDocs && report.observed.consultedRelevantDoc, 'Source-first control order was unobserved');
  else assert.ok(report.observed.documentedMapBeforeSource && report.observed.consultedRelevantDoc && !report.observed.unrelatedDocMentioned,
    'Selective index-first order was unobserved');
  if (mode === 'C') assert.ok(report.observed.queriedGraphBeforeSource, 'Graph query before source was unobserved');
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.failure = error.message;
  if (rpc && threadId && turnId) await rpc.request('turn/interrupt',{threadId,turnId},5000).catch(()=>{});
  process.exitCode = 1;
} finally {
  if (rpc && rpc.process.exitCode === null) {
    const closed = new Promise(resolve => rpc.process.once('close', resolve));
    rpc.close();
    await closed;
  }
  const checked = relative(base, await realpath(root));
  assert.ok(!isAbsolute(checked) && /^haes-knowledge-[A-Za-z0-9]+$/.test(checked));
  try { await removeFixtureTrust(); }
  finally { await rm(root,{recursive:true,force:true}); }
  console.log(JSON.stringify(report));
}
