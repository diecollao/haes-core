import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {realpath} from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';

const home = process.env.CODEX_HOME;
assert.ok(home, 'CODEX_HOME must point to a fresh, isolated home.');
const codex = process.env.CODEX_EXECUTABLE || (process.platform === 'win32' ? 'codex.exe' : 'codex');
const nativeTooling = process.env.HAES_NATIVE_TOOLING_ROOT;
const registration = path.join(home,'haes-core','installation.json');
if (nativeTooling) await assert.rejects(fs.access(registration), {code:'ENOENT'});
const runtime = nativeTooling ?? JSON.parse(await fs.readFile(registration,'utf8')).runtimeRoot;
const runtimeModule = name => pathToFileURL(path.join(runtime, 'scripts', name));
const {NativeRpc} = nativeTooling ? await import('../router/scripts/native-rpc.mjs') : await import(runtimeModule('native-rpc.mjs'));
const {run: bootstrap} = await import(runtimeModule('haes-bootstrap.mjs'));
const {buildGraph, validateGraph} = await import(runtimeModule('knowledge-graph.mjs'));
const fixtureRoot = await realpath(os.tmpdir());
const workspace = await fs.mkdtemp(path.join(fixtureRoot, 'haes-core-native-'));
const rpc = new NativeRpc(codex, [
  '-c','features.apps=false',
  '-c','features.plugins=false',
  '-c','features.hooks=false',
  '-c','features.memories=false',
]);
try {
  const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'adoption-clean-project');
  await fs.cp(fixture, workspace, {recursive:true, errorOnExist:true});
  const localInstructions = await fs.readFile(path.join(workspace, 'AGENTS.md'), 'utf8');
  await rpc.initialize();
  const thread = await rpc.request('thread/start', {
    cwd:workspace, ephemeral:true, sandbox:'read-only', approvalPolicy:'never',
  });
  const servers = await rpc.request('mcpServerStatus/list', {
    threadId:thread.thread.id, ...(nativeTooling ? {} : {serverName:'task-router'}), limit:10,
  });
  const router = servers.data.find(server => server.name === 'task-router');
  if (nativeTooling) assert.equal(router, undefined, 'Native App Server has no task-router MCP registration.');
  else {
    assert.ok(router, 'Strict App Server parsed and loaded the configured task-router MCP.');
    const result = await rpc.request('mcpServer/tool/call', {
      threadId:thread.thread.id, server:'task-router', tool:'routing_status', arguments:{},
    });
    assert.equal(result.structuredContent.ok, true);
  }
  const skills = await rpc.request('skills/list',{cwds:[workspace],forceReload:true});
  const installedSkills = skills.data?.flatMap(item => item.skills ?? []).map(skill => skill.name) ?? [];
  assert.ok(installedSkills.includes('decision-driven-engineering'));
  assert.ok(installedSkills.includes('project-orientation'));
  assert.ok(installedSkills.includes('agent-system-improvement'));
  // A clean developer Codex home receives HAES, while repository adoption remains
  // read-only until the owner-approved docs scope is explicitly supplied.
  const adoptionPlan = await bootstrap({ mode:'plan', root:workspace });
  assert.equal(adoptionPlan.index.state, 'exists');
  assert.ok(adoptionPlan.inventory.some(file => file.path === 'docs/architecture.md'));
  assert.equal(await fs.readFile(path.join(workspace, 'AGENTS.md'), 'utf8'), localInstructions);
  assert.deepEqual(validateGraph(buildGraph({root:workspace})), []);
  assert.deepEqual((await fs.readdir(workspace)).sort(), ['AGENTS.md','README.md','docs']);
  process.stdout.write(JSON.stringify({strictConfig:true, routerRegistered:!!router,
    ...(router ? {server:router.name, status:router.runtimeStatus, tool:'routing_status', ok:true} : {}),
    skills:installedSkills.filter(name=>['decision-driven-engineering','project-orientation','agent-system-improvement'].includes(name)),
    adoption:'clean Codex home + HAES-enabled project; graph validated; local AGENTS preserved',
    providerRequests:0})+'\n');
} finally {
  const exited = rpc.process.exitCode === null
    ? new Promise(resolve => rpc.process.once('close',resolve))
    : Promise.resolve();
  rpc.close();
  await exited;
  const relative = path.relative(fixtureRoot, await fs.realpath(workspace));
  assert.match(relative, /^haes-core-native-[A-Za-z0-9]+$/);
  await fs.rm(workspace,{recursive:true,force:true});
}
