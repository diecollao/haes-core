import {performance} from 'node:perf_hooks';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {fixtures,implementValue,implementStatus} from './fixtures.mjs';
import {runCase} from './pilot.mjs';

// A matched, deterministic replay of a direct Native procedure and the existing
// Managed D topology. This is an evaluation harness, not another scheduler.
const nativeProcedure={
  id:'native',
  context:fixture=>({task:fixture.id,acceptance:fixture.expected,steps:['inspect relevant docs','implement','run oracle','independent review','correct if needed']}),
  run(fixture,{defect=false,fault=Boolean(fixture.fault)}={}) {
    let candidate={result:implementValue(fixture),status:implementStatus(fixture)};
    if(defect) candidate.status='broken';
    let reviewed=Object.keys(fixture.expected).every(key=>candidate[key]===fixture.expected[key]);
    let retries=0;
    // Cooperative recovery assumption: direct agent notices interruption and retries once.
    if(fault){retries=1; candidate={result:implementValue(fixture),status:implementStatus(fixture)}; reviewed=true;}
    const accepted=Object.keys(fixture.expected).every(key=>candidate[key]===fixture.expected[key]);
    return {accepted,retries,recovery:fault?(accepted?true:false):null,
      reviewCaughtInjectedDefect:defect?!reviewed:null,
      coordinationOperations:0, humanInterventions:0,
      context: this.context(fixture)};
  },
};

function measured(row,mode,contextBytes,elapsedMs){
  return {fixture:row.fixture,category:row.category,mode,accepted:row.accepted,
    reviewCaughtInjectedDefect:row.reviewCaughtInjectedDefect??null,
    fault:row.recovery!==null,recovered:row.recovery,
    retries:row.retries,coordinationOperations:row.coordinationOperations,
    humanInterventions:row.humanInterventions,
    replayWallMs:elapsedMs,contextBytes,
    contextTokenEstimate:null};
}

function summarize(rows,mode){
  const values=rows.filter(row=>row.mode===mode);
  const sum=key=>values.reduce((total,row)=>total+row[key],0);
  const faults=values.filter(row=>row.fault);
  const defects=values.filter(row=>row.reviewCaughtInjectedDefect!==null);
  return {mode,cases:values.length,accepted:values.filter(row=>row.accepted).length,
    correctnessRate:values.length?values.filter(row=>row.accepted).length/values.length:null,
    reviewInjectedDefects: defects.length,
    injectedDefectsCaught:defects.filter(row=>row.reviewCaughtInjectedDefect).length,
    recoveryCases:faults.length,recoveredFaults:faults.filter(row=>row.recovered).length,
    replayWallMs:sum('replayWallMs'),meanContextBytes:values.length?sum('contextBytes')/values.length:null,
    coordinationOperations:sum('coordinationOperations'),humanInterventions:sum('humanInterventions'),
    modelTokens:null,providerLatencyMs:null,liveHumanInterventions:null};
}

export function runOptionalModePilot(){
  const rows=[];
  for(const fixture of fixtures){
    const context=nativeProcedure.context(fixture);
    let start=performance.now();
    const native=nativeProcedure.run(fixture);
    rows.push(measured({fixture:fixture.id,category:fixture.category,...native},'native',Buffer.byteLength(JSON.stringify(context)),performance.now()-start));
    start=performance.now();
    const managed=runCase(fixture,'D');
    // Context proxy is the serialized managed contract + event/evidence record.
    const managedContext={fixture,events:managed.events,acceptance:fixture.expected};
    rows.push(measured({...managed,coordinationOperations:managed.coordinationEvents,humanInterventions:0},'managed',Buffer.byteLength(JSON.stringify(managedContext)),performance.now()-start));
  }
  const defectFixture=fixtures[0];
  for(const mode of ['native','managed']){
    const start=performance.now();
    if(mode==='native'){
      const context=nativeProcedure.context(defectFixture);
      const row=nativeProcedure.run(defectFixture,{defect:true});
      rows.push(measured({fixture:defectFixture.id,category:defectFixture.category,...row},mode,Buffer.byteLength(JSON.stringify(context)),performance.now()-start));
    }else{
      const row=runCase(defectFixture,'D',{injectDefect:true});
      rows.push(measured({...row,coordinationOperations:row.coordinationEvents,humanInterventions:0},mode,Buffer.byteLength(JSON.stringify({defectFixture,events:row.events,acceptance:defectFixture.expected})),performance.now()-start));
    }
  }
  return {schemaVersion:1,kind:'deterministic-mode-replay',modes:['native','managed'],
    cases:rows,summary:['native','managed'].map(mode=>summarize(rows,mode)),
    interpretation:{native:'Scripted direct-procedure baseline; no native model/runtime execution occurred.',
      managed:'Existing Managed D topology from router/scripts/eval/pilot.mjs, replayed against the same fixture oracle.',
      wallTime:'Observed local JavaScript replay duration; excludes model, tool, filesystem and human latency.',
      contextBytes:'Serialized fixture/procedure or fixture/event/evidence bytes; not a token count or actual context window usage.',
      humanInterventions:'Zero by scripted preauthorization; real intervention frequency is unmeasured.',
      recovery:'Native retry is a cooperative scripted assumption. Managed recovery behavior is tested separately by the existing worker-loss scenario.',
      liveModelMetrics:null}};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))
  process.stdout.write(JSON.stringify(runOptionalModePilot(),null,2)+'\n');
