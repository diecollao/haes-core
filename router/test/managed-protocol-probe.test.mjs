import test from 'node:test';
import assert from 'node:assert/strict';
import {runManagedProtocolProbe} from '../scripts/eval/managed-protocol-probe.mjs';

test('Managed guard probe exercises protocol checks on synthetic state',async t=>{
  const report=await runManagedProtocolProbe(t);
  assert.equal(report.summary.managedGuardsExercised,5);
  assert.equal(report.summary.guardedFailures,4);
  assert.equal(report.summary.quarantinedAmbiguousRecovery,1);
  assert.ok(report.cases.every(row=>row.wallMs>=0&&row.actionInputBytes>0));
  assert.deepEqual(report.cases.map(row=>row.actual.outcome),['rejected','rejected','rejected','rejected','quarantined']);
  assert.equal(report.summary.nativeRuntimeObservations,0);
  assert.match(report.interpretation.native,/no Native agent/);
  process.stdout.write(`MANAGED_PROTOCOL_PROBE ${JSON.stringify(report.summary)}\n`);
});
