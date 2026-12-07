import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import guard from '../payload/codex/supermemory/remote-memory-guard.cjs';

const now = Date.UTC(2026, 0, 1);
const authorization = {
  HAES_SUPERMEMORY_REMOTE: 'authorized',
  HAES_SUPERMEMORY_OPERATIONS: 'recall, mcp',
  HAES_SUPERMEMORY_EXPIRES_AT: new Date(now + 60_000).toISOString(),
};

test('memory opt-in requires explicit operation and bounded unexpired authorization', () => {
  assert.equal(guard.isAuthorized('recall', {}, now), false);
  assert.equal(guard.isAuthorized('recall', authorization, now), true);
  assert.equal(guard.isAuthorized('flush', authorization, now), false);
  assert.equal(guard.isAuthorized('recall', authorization, now + 60_000), false);
  const overlong = { ...authorization, HAES_SUPERMEMORY_EXPIRES_AT: new Date(now + 9 * 3_600_000).toISOString() };
  assert.equal(guard.isAuthorized('recall', overlong, now), false);
});

test('the unapproved hook denies and the unapproved MCP responds without loading an adapter', () => {
  const modulePath = fileURLToPath(new URL('../payload/codex/supermemory/remote-memory-guard.cjs', import.meta.url));
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('HAES_SUPERMEMORY_')));
  const run = (operation, input = '') => spawnSync(
    process.execPath, ['-e', 'require(process.argv[1]).enforce(process.argv[2])', modulePath, operation],
    { input, encoding: 'utf8', env: cleanEnv, timeout: 10_000 },
  );
  const hook = run('approval');
  assert.equal(hook.status, 0);
  assert.equal(JSON.parse(hook.stdout).hookSpecificOutput.permissionDecision, 'deny');
  const mcp = run('mcp', '{"jsonrpc":"2.0","id":1,"method":"initialize"}\n');
  assert.equal(mcp.status, 0);
  assert.equal(JSON.parse(mcp.stdout).error.code, -32003);
});
