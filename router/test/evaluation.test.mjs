import test from 'node:test';
import assert from 'node:assert/strict';
import {runPilot,runCase} from '../scripts/eval/pilot.mjs';
import {fixtures} from '../scripts/eval/fixtures.mjs';

test('A/B/C/D execute identical acceptance cases with bounded children and unknown model metrics',()=>{
  const result=runPilot();
  assert.equal(result.cases.length,40);
  for(const topology of ['A','B','C','D']) {
    const cases=result.cases.filter(row=>row.topology===topology);
    assert.deepEqual(cases.map(row=>row.fixture),fixtures.map(row=>row.id));
    assert.ok(cases.every(row=>row.functionalCorrectness && row.accepted));
    assert.ok(cases.every(row=>row.peakChildren<=6));
    assert.ok(cases.every(row=>row.tokenUsage===null && row.costUsd===null && row.observedModels===null));
  }
});
test('a changed candidate fails the common oracle and independent reviews catch it',()=>{
  const result=runPilot();
  assert.ok(result.defectCases.every(row=>!row.accepted && row.escapedDefects===0));
  assert.ok(result.defectCases.filter(row=>row.topology!=='A').every(row=>row.reviewCaughtInjectedDefect));
  assert.equal(result.defectCases[0].reviewCaughtInjectedDefect,null);
});
test('worker loss recovers within budget and exhausted retry cannot be accepted',()=>{
  const result=runPilot();
  assert.equal(result.cases.filter(row=>row.recovery===true).length,4);
  assert.ok(result.exhaustedCases.every(row=>!row.accepted && row.recovery===false && row.retries===0));
});
test('parallel DAG retains the common oracle while changing only controlled scheduling',()=>{
  const sequential=runCase(fixtures[1],'C');
  const parallel=runCase(fixtures[1],'D');
  assert.equal(sequential.accepted,parallel.accepted);
  assert.equal(sequential.logicalTicks-parallel.logicalTicks,1);
  assert.throws(()=>runCase(fixtures[0],'unknown'),/UNKNOWN_TOPOLOGY/);
  assert.throws(()=>runCase(fixtures[0],'A',{maxRetries:4}),/INVALID_RETRY_LIMIT/);
});
