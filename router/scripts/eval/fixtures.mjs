// Synthetic engineering cases use a shared oracle across all topologies.
export const fixtures = [
  {id:'localized-bug', category:'bug', input:{value:-3}, expected:{result:3, status:'ok'}},
  {id:'ordinary-feature', category:'feature', input:{value:4}, expected:{result:8, status:'ok'}},
  {id:'cross-cutting', category:'cross-cutting', input:{value:7}, expected:{result:14, status:'ok'}},
  {id:'frontend-state', category:'frontend', input:{value:0}, expected:{result:0, status:'empty'}},
  {id:'authorization', category:'security', input:{value:5, authorized:false}, expected:{result:null, status:'denied'}},
  {id:'atomic-update', category:'concurrency', input:{value:5, updates:2}, expected:{result:7, status:'ok'}},
  {id:'payment-retry', category:'payments', input:{value:120, duplicate:true}, expected:{result:120, status:'ok'}},
  {id:'schema-migration', category:'migration', input:{legacyValue:9}, expected:{result:9, status:'ok'}},
  {id:'adapter-contract', category:'integration', input:{value:'6'}, expected:{result:6, status:'ok'}},
  {id:'interrupted-worker', category:'interruption', input:{value:2}, expected:{result:4, status:'ok'}, fault:'worker-lost'},
];

export function implementValue(fixture) {
  const value = fixture.input;
  switch (fixture.category) {
    case 'bug': return Math.abs(value.value);
    case 'security': return value.authorized ? value.value : null;
    case 'concurrency': return value.value + value.updates;
    case 'payments': return value.value;
    case 'migration': return value.legacyValue;
    case 'integration': return Number(value.value);
    default: return value.value * 2;
  }
}

export function implementStatus(fixture) {
  if (fixture.category === 'security' && !fixture.input.authorized) return 'denied';
  if (fixture.category === 'frontend' && fixture.input.value === 0) return 'empty';
  return 'ok';
}
