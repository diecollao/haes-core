import test from 'node:test';
import assert from 'node:assert/strict';
import {runOptionalModePilot} from '../scripts/eval/optional-mode-pilot.mjs';
import {fixtures} from '../scripts/eval/fixtures.mjs';

test('optional-mode replay compares matched fixtures and reports honest unknowns',()=>{
  const report=runOptionalModePilot();
  assert.equal(report.cases.length,fixtures.length*2+2);
  for(const mode of ['native','managed']){
    const cases=report.cases.filter(row=>row.mode===mode);
    assert.equal(cases.filter(row=>row.fixture!=='localized-bug'||row.reviewCaughtInjectedDefect===null).length,fixtures.length);
    assert.ok(cases.every(row=>row.contextBytes>0&&row.replayWallMs>=0));
    assert.ok(cases.every(row=>row.contextTokenEstimate===null));
  }
  assert.ok(report.summary.every(row=>row.modelTokens===null&&row.providerLatencyMs===null&&row.liveHumanInterventions===null));
  assert.match(report.interpretation.native,/no native model\/runtime execution/);
});

test('fault replay and injected review defect remain visible per mode',()=>{
  const report=runOptionalModePilot();
  for(const mode of ['native','managed']){
    const cases=report.cases.filter(row=>row.mode===mode);
    assert.equal(cases.filter(row=>row.fault).length,1);
    assert.equal(cases.find(row=>row.fault).recovered,true);
    const defect=cases.find(row=>row.reviewCaughtInjectedDefect!==null);
    assert.ok(defect.reviewCaughtInjectedDefect);
    assert.equal(defect.accepted,false);
  }
});
