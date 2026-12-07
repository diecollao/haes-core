import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reserveCapacity, markSpawnAttempt, registerNative, reconcileReservation } from '../dist/lifecycle.js';

const { JsonStore } = await import(process.env.HAES_STORE_MODULE || '../dist/store.js');
const at = '2026-12-06T12:00:00Z';
const request = id => ({ id, taskId: 'task', agentId: id, at });
async function setup(t) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'haes-lifecycle-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const makeStore = () => new JsonStore(directory, value => value, () => ({ reservations: [] }));
  return makeStore;
}

test('atomic ledger transaction bounds concurrent capacity with legacy reservations', async t => {
  const makeStore = await setup(t);
  const outcomes = await Promise.allSettled(Array.from({ length: 10 }, (_, index) => makeStore().transact(undefined, db => ({ reservations: reserveCapacity(db.reservations, request(`worker${index}`), 6, 3) }))));
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 3);
  assert.equal(outcomes.filter(result => result.status === 'rejected').length, 7);
  assert.equal((await makeStore().read()).data.reservations.length, 3);
});

test('interruption boundaries recover from disk without freeing ambiguous capacity', async t => {
  const makeStore = await setup(t);
  await makeStore().transact(undefined, db => ({ reservations: reserveCapacity(db.reservations, request('lead')) }));
  assert.equal((await makeStore().read()).data.reservations[0].phase, 'reserved');
  await makeStore().transact(undefined, db => ({ reservations: markSpawnAttempt(db.reservations, 'lead', at) }));
  assert.equal((await makeStore().read()).data.reservations[0].phase, 'spawn_pending');
  const observation = { status: 'running', source: 'runtime_observed', nativeRef: 'native-lead', evidenceRef: 'synthetic-runtime', at };
  await makeStore().transact(undefined, db => ({ reservations: registerNative(db.reservations, 'lead', observation) }));
  const snapshot = await makeStore().read();
  await assert.rejects(makeStore().transact(snapshot.revision, db => {
    reconcileReservation(db.reservations, 'lead', { ...observation, status: 'terminal', slotReleased: true });
    throw new Error('synthetic-crash-before-commit');
  }), /synthetic-crash/);
  assert.equal((await makeStore().read()).data.reservations[0].phase, 'registered');
  await makeStore().transact(undefined, db => ({ reservations: reconcileReservation(db.reservations, 'lead', { ...observation, status: 'terminal', slotReleased: true }) }));
  const final = (await makeStore().read()).data.reservations[0];
  assert.equal(final.phase, 'released');
  assert.equal(final.history.length, 4);
});
