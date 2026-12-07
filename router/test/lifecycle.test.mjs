import test from 'node:test';
import assert from 'node:assert/strict';
import { reserveCapacity, markSpawnAttempt, registerNative, reconcileReservation, cancelUnspawned, heartbeatReservation } from '../dist/lifecycle.js';

const at = '2026-12-06T12:00:00Z';
const later = '2026-12-07T12:00:00Z';
const request = (id = 'lead') => ({ id, taskId: 'task', agentId: id, at });
const observation = (status, source = 'runtime_observed') => ({ status, source, evidenceRef: 'fixture-runtime-record', nativeRef: 'native-lead', at: later, ...(status === 'terminal' ? { slotReleased: true } : {}) });

test('reserve counts legacy unknown capacity globally and preserves immutable inputs', () => {
  let ledger = [];
  for (const id of ['a', 'b', 'c']) ledger = reserveCapacity(ledger, request(id), 6, 3);
  assert.throws(() => reserveCapacity(ledger, request('d'), 6, 3), /CAPACITY_EXHAUSTED/);
  assert.equal(ledger.length, 3);
  assert.deepEqual(reserveCapacity(ledger, request('a'), 6, 3), ledger);
  assert.throws(() => reserveCapacity(ledger, { ...request('a'), taskId: 'other' }), /RESERVATION_CONFLICT/);
});

test('failure before spawn can cancel safely and retries retain history', () => {
  const reserved = reserveCapacity([], request());
  const cancelled = cancelUnspawned(reserved, 'lead', later, 'fixture-before-spawn');
  assert.equal(reserved[0].phase, 'reserved');
  assert.equal(cancelled[0].phase, 'released');
  assert.deepEqual(cancelUnspawned(cancelled, 'lead', later, 'fixture'), cancelled);
  assert.equal(cancelled[0].history.length, 2);
});

test('interruption after spawn intent retains reservation for unknown or absent runtime', () => {
  const pending = markSpawnAttempt(reserveCapacity([], request()), 'lead', at);
  assert.throws(() => cancelUnspawned(pending, 'lead', later, 'fixture'), /SPAWN_OUTCOME_REQUIRED/);
  for (const status of ['unknown', 'not_found', 'terminal']) {
    const reconciled = reconcileReservation(pending, 'lead', observation(status));
    assert.equal(reconciled[0].phase, 'quarantined');
    assert.throws(() => reserveCapacity(reconciled, request('worker'), 1), /CAPACITY_EXHAUSTED/);
  }
});

test('registered native completion releases only matching observed evidence and is idempotent', () => {
  const registered = registerNative(markSpawnAttempt(reserveCapacity([], request()), 'lead', at), 'lead', { ...observation('running'), at });
  assert.equal(reconcileReservation(registered, 'lead', observation('terminal', 'caller_report'))[0].phase, 'quarantined');
  assert.equal(reconcileReservation(registered, 'lead', { ...observation('terminal'), slotReleased: false })[0].phase, 'quarantined');
  assert.throws(() => reconcileReservation(registered, 'lead', { ...observation('terminal'), nativeRef: 'unrelated' }), /NATIVE_REFERENCE_CONFLICT/);
  const released = reconcileReservation(registered, 'lead', observation('terminal'));
  assert.equal(released[0].phase, 'released');
  assert.equal(released[0].nativeRef, 'native-lead');
  assert.deepEqual(reconcileReservation(released, 'lead', observation('terminal')), released);
  assert.equal(reserveCapacity(released, request('worker'), 1).length, 2);
});

test('global ceiling counts lead and descendants and parent release waits for children', () => {
  let ledger = registerNative(reserveCapacity([], request()), 'lead', { ...observation('running'), at });
  for (let index = 0; index < 5; index++) ledger = reserveCapacity(ledger, { ...request(`worker${index}`), parentAgentId: 'lead' });
  assert.throws(() => reserveCapacity(ledger, request('extra')), /CAPACITY_EXHAUSTED/);
  assert.throws(() => reconcileReservation(ledger, 'lead', observation('terminal')), /ACTIVE_CHILDREN/);
  assert.throws(() => reserveCapacity([], { ...request('orphan'), parentAgentId: 'missing' }), /PARENT_NOT_REGISTERED/);
});

test('heartbeat never releases by age and rejects stale evidence', () => {
  const ledger = heartbeatReservation(reserveCapacity([], request()), 'lead', later);
  assert.equal(ledger[0].phase, 'reserved');
  assert.equal(ledger[0].heartbeatAt, later);
  assert.throws(() => heartbeatReservation(ledger, 'lead', at), /STALE_OBSERVATION/);
});
