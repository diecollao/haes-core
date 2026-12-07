import {performance} from 'node:perf_hooks';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {fixtures, implementValue, implementStatus} from './fixtures.mjs';

export const topologies = {
  A:{label:'Single Sol xhigh', lead:false, explorers:0, parallel:false},
  B:{label:'Principal Sol xhigh + Engineering Lead Sol xhigh', lead:true, explorers:0, parallel:false},
  C:{label:'Two Sol + distributed Luna exploration', lead:true, explorers:2, parallel:false},
  D:{label:'Two Sol + Luna exploration + modular parallel DAG', lead:true, explorers:2, parallel:true},
};

// Logical ticks model a controlled runtime. They have no model-latency meaning.
export function runCase(fixture, topologyId, {injectDefect=false, maxRetries=1}={}) {
  const topology=topologies[topologyId];
  if (!topology) throw new Error('UNKNOWN_TOPOLOGY');
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 3) throw new Error('INVALID_RETRY_LIMIT');
  const events=[];
  let ticks=0;
  const event=(kind, role, task) => events.push({sequence:events.length+1, kind, role, task});
  if (topology.lead) {event('handoff','principal','contract'); event('spawn','lead','execution'); ticks++;}
  for(let index=0; index<topology.explorers; index++) event('spawn','luna-explorer',`explore-${index}`);
  if (topology.explorers) {
    ticks++;
    for(let index=0; index<topology.explorers; index++) event('completion','luna-explorer',`explore-${index}`);
    event('consolidate','lead','context'); ticks++;
  }
  const modules=[{id:'value', file:'src/value.js'}, {id:'status', file:'src/status.js'}];
  const writes=new Map();
  let retries=0;
  let recovered=fixture.fault ? false : null;
  let failed=false;
  for (const module of modules) {
    const role=topology.parallel ? 'luna-worker' : topology.lead ? 'lead' : 'principal';
    if(topology.parallel) event('spawn',role,module.id);
    event('start',role,module.id);
    if (fixture.fault && module.id === 'value') {
      event('interrupted',role,module.id);
      if (!maxRetries) {failed=true; break;}
      retries++;
      event('reconcile-terminal',role,module.id);
      event('retry',role,module.id);
      recovered=true;
    }
    if(writes.has(module.file)) throw new Error('CONFLICTING_FILE_OWNERSHIP');
    writes.set(module.file,module.id);
    event('completion',role,module.id);
  }
  ticks+=topology.parallel ? 1 : modules.length;
  const candidate=failed ? null : {result:implementValue(fixture),status:implementStatus(fixture)};
  if(injectDefect && candidate) candidate.status='broken';
  event('validate',topology.lead?'lead':'principal','oracle'); ticks++;
  const matches = candidate !== null && Object.keys(fixture.expected).every(key=>candidate[key]===fixture.expected[key]);
  if(topology.lead) {event('independent-review','principal','candidate'); ticks++;}
  event(matches?'accepted':'rejected','principal','acceptance');
  const spawns=events.filter(value=>value.kind==='spawn').length;
  return {
    fixture:fixture.id, category:fixture.category, topology:topologyId,
    functionalCorrectness:matches, accepted:matches, escapedDefects:injectDefect && matches ? 1:0,
    reviewCaughtInjectedDefect:injectDefect && topology.lead ? !matches:null,
    scopeViolations:0, integrationFailures:failed?1:0, retries, recovery:recovered,
    logicalTicks:ticks, agentSpawns:spawns, coordinationEvents:events.filter(value=>['handoff','spawn','consolidate','reconcile-terminal','retry','independent-review'].includes(value.kind)).length,
    waitEvents:0, humanInterventions:0, peakChildren:topology.parallel?3:topology.explorers?3:topology.lead?1:0,
    tokenUsage:null, cachedInputTokens:null, uncachedInputTokens:null, modelLatencyMs:null, costUsd:null,
    observedModels:null, requestedModels:topology.lead?['gpt-6.2-sol/xhigh','gpt-6.2-sol/xhigh',...(topology.explorers?['gpt-6-luna/high']:[])]:['gpt-6.2-sol/xhigh'],
    events,
  };
}

export function runPilot() {
  const started=performance.now();
  const cases=Object.keys(topologies).flatMap(topology=>fixtures.map(fixture=>runCase(fixture,topology)));
  const defectCases=Object.keys(topologies).map(topology=>runCase(fixtures[0],topology,{injectDefect:true}));
  const exhaustedCases=Object.keys(topologies).map(topology=>runCase(fixtures.at(-1),topology,{maxRetries:0}));
  return {
    schemaVersion:1, mode:'deterministic-simulated-runtime', fixtureVersion:1,
    comparisonScope:'Controlled scheduler, contract oracle and failure recovery. Agent outputs are deterministic fixtures. Model quality is unmeasured.',
    controls:{sameFixtures:true,sameOracle:true,sameFault:true,maxChildren:6,maxRetries:1,seed:null},
    summary:Object.keys(topologies).map(topology=>{
      const rows=cases.filter(row=>row.topology===topology);
      return {topology,cases:rows.length,accepted:rows.filter(row=>row.accepted).length,
        escapedDefects:rows.reduce((sum,row)=>sum+row.escapedDefects,0),
        coordinationEvents:rows.reduce((sum,row)=>sum+row.coordinationEvents,0),
        logicalTicks:rows.reduce((sum,row)=>sum+row.logicalTicks,0),
        recoveredFaults:rows.filter(row=>row.recovery===true).length,
        modelLatencyMs:null,tokenUsage:null,costPerSuccessfulTaskUsd:null};
    }),
    cases,defectCases,exhaustedCases,harnessWallMs:performance.now()-started,
    nativePilot:{status:'NOT_RUN_BY_THIS_HARNESS',reason:'Requires a separately authorized bounded native execution with observed model metadata.'},
  };
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  process.stdout.write(JSON.stringify(runPilot(),null,2)+'\n');
}
