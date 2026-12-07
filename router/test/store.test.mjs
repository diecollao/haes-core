import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { JsonStore } from '../dist/store.js';

const validate = value => {
  if (!value || !Number.isSafeInteger(value.count) || value.count < 0) throw new Error('Invalid counter');
  return value;
};
async function setup(t) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'router-store-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return { directory, store: new JsonStore(directory, validate, () => ({ count: 0 })) };
}
function child(script, args) {
  return new Promise((resolve, reject) => {
    const process = spawn(globalThis.process.execPath, ['--input-type=module', '-e', script, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    process.stderr.on('data', bytes => { stderr += bytes; });
    process.on('error', reject);
    process.on('exit', code => code === 0 ? resolve() : reject(new Error(`Child exit ${code}: ${stderr}`)));
  });
}

test('initialization, persisted revision, stale revisions, and rejected mutations', async t => {
  const { directory, store } = await setup(t);
  assert.deepEqual(await store.read(), { revision: 0, data: { count: 0 } });
  assert.deepEqual(await store.transact(0, data => ({ count: data.count + 1 })), { revision: 1, data: { count: 1 } });
  await assert.rejects(store.transact(0, () => ({ count: 999 })), /Revision conflict/);
  await assert.rejects(store.transact(1, () => ({ count: -1 })), /Invalid counter/);
  await assert.rejects(store.transact(1, () => { throw new Error('Cancelled'); }), /Cancelled/);
  assert.deepEqual(await new JsonStore(directory, validate, () => ({ count: 100 })).read(), { revision: 1, data: { count: 1 } });
  const envelope = JSON.parse(await fs.readFile(join(directory, 'state.json'), 'utf8'));
  assert.equal(envelope.format, 1);
  assert.match(envelope.digest, /^[0-9a-f]{64}$/);
});

test('a versioned store starts fresh when there is no prior state and never merges it later', async t => {
  const { directory } = await setup(t);
  const old = join(directory, 'old');
  const current = new JsonStore(join(directory, 'current'), validate, () => ({ count: 0 }), old);
  assert.deepEqual(await current.read(), { revision: 0, data: { count: 0 } });
  await assert.rejects(fs.lstat(old), /ENOENT/);
  const previous = new JsonStore(old, validate, () => ({ count: 5 }));
  await previous.transact(0, () => ({ count: 6 }));
  assert.deepEqual(await current.read(), { revision: 0, data: { count: 0 } });
});

test('invalid or redirected prior state fails closed and is never rewritten', async t => {
  const { directory } = await setup(t);
  const old = join(directory, 'old');
  const currentDir = join(directory, 'current');
  const current = new JsonStore(currentDir, validate, () => ({ count: 0 }), old);
  await fs.mkdir(old);
  const priorPath = join(old, 'state.json');
  await fs.writeFile(priorPath, 'incomplete state fixture');
  await assert.rejects(current.read(), /corruption/);
  assert.equal(await fs.readFile(priorPath, 'utf8'), 'incomplete state fixture');
  assert.deepEqual(await fs.readdir(currentDir), ['.locks']);
  const redirect = join(directory, 'redirect');
  await fs.symlink(old, redirect, process.platform==='win32'?'junction':'dir');
  const redirected = new JsonStore(join(directory, 'other'), validate, () => ({ count: 0 }), redirect);
  await assert.rejects(redirected.read(), /Unsafe previous store directory/);
});

test('cross-process contention preserves every update', { timeout: 25_000 }, async t => {
  const { directory, store } = await setup(t);
  await store.read();
  const script = `
    import { JsonStore } from ${JSON.stringify(new URL('../dist/store.js', import.meta.url).href)};
    const store = new JsonStore(process.argv[1], value => {
      if (!Number.isSafeInteger(value?.count)) throw new Error('Invalid counter');
      return value;
    }, () => ({ count: 0 }));
    for (let index = 0; index < 15; index++) {
      await store.transact(undefined, async value => {
        await new Promise(resolve => setTimeout(resolve, Math.random() * 3));
        return { count: value.count + 1 };
      });
    }
  `;
  await Promise.all(Array.from({ length: 6 }, () => child(script, [directory])));
  assert.deepEqual(await store.read(), { revision: 90, data: { count: 90 } });
});

test('recovers claims from a crashed process without changing committed data', async t => {
  const { directory, store } = await setup(t);
  await store.transact(0, () => ({ count: 2 }));
  const script = `
    import * as fs from 'node:fs/promises';
    import { join } from 'node:path';
    import { randomUUID } from 'node:crypto';
    import { JsonStore } from ${JSON.stringify(new URL('../dist/store.js', import.meta.url).href)};
    const store = new JsonStore(process.argv[1], value => value, () => ({ count: 0 }));
    await store.transact(1, async () => {
      await fs.writeFile(join(process.argv[1], '.state-' + process.pid + '-' + randomUUID() + '.tmp'), 'partial');
      process.exit(0);
    });
  `;
  await child(script, [directory]);
  assert.equal((await fs.readdir(join(directory, '.locks'))).length, 1);
  assert.deepEqual(await store.read(), { revision: 1, data: { count: 2 } });
  assert.deepEqual(await fs.readdir(join(directory, '.locks')), []);
  assert.deepEqual((await fs.readdir(directory)).sort(), ['.locks', 'state.json']);
});

test('live claims are never broken based on age, and waiting is bounded', { timeout: 15_000 }, async t => {
  const { directory, store } = await setup(t);
  await store.read();
  const claim = join(directory, '.locks', `${process.pid}-${randomUUID()}`);
  await fs.mkdir(claim);
  await fs.writeFile(join(claim, 'ticket'), '1');
  await fs.utimes(claim, new Date(0), new Date(0));
  const started = Date.now();
  await assert.rejects(store.read(), /Store lock timeout/);
  assert.ok(Date.now() - started >= 9_000);
  assert.ok((await fs.stat(claim)).isDirectory());
  await fs.rm(claim, { recursive: true });
  assert.equal((await store.read()).revision, 0);
});

test('corrupt and oversized state fails closed without reinitializing', async t => {
  const { directory, store } = await setup(t);
  await store.read();
  const path = join(directory, 'state.json');
  const pristine = await fs.readFile(path, 'utf8');
  const changed = JSON.parse(pristine);
  changed.data.count = 900;
  await fs.writeFile(path, JSON.stringify(changed));
  await assert.rejects(store.read(), /corruption/);
  await assert.rejects(store.transact(undefined, () => ({ count: 10 })), /corruption/);
  assert.equal(JSON.parse(await fs.readFile(path, 'utf8')).data.count, 900);
  await fs.writeFile(path, '{truncated');
  await assert.rejects(store.read(), /corruption/);
  await fs.writeFile(path, Buffer.alloc(10 * 1024 * 1024 + 1));
  await assert.rejects(store.read(), /Invalid store file/);
  await fs.writeFile(path, pristine);
  assert.equal((await store.read()).data.count, 0);
});

test('oversized and lossy writes preserve the previous snapshot', async t => {
  const { directory, store } = await setup(t);
  await store.read();
  await assert.rejects(store.transact(0, () => ({ count: 1, large: 'x'.repeat(10 * 1024 * 1024) })), /size limit/);
  await assert.rejects(store.transact(0, () => ({ count: 1, missing: undefined })), /JSON serializable/);
  assert.deepEqual(await store.read(), { revision: 0, data: { count: 0 } });
  assert.deepEqual((await fs.readdir(directory)).sort(), ['.locks', 'state.json']);
});
