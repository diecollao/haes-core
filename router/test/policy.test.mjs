import test from 'node:test';
import assert from 'node:assert/strict';
import { recommend } from '../dist/policy.js';
import { catalogSchema } from '../dist/schema.js';
import { catalog, contract } from './fixtures.mjs';
const cases=[
  [{risk:'low',complexity:'trivial'},'gpt-6-luna','low'],
  [{},'gpt-6.2-sol','medium'],
  [{complexity:'complex'},'gpt-6.2-sol','high'],
  [{risk:'high'},'gpt-6.2-sol','high'],
  [{domain:'frontend',risk:'low',complexity:'trivial'},'gpt-6.1-terra','low'],
  [{domain:'frontend'},'gpt-6.1-terra','medium'],
  [{domain:'architecture',complexity:'complex'},'gpt-6.2-sol','xhigh'],
  [{domain:'concurrency',risk:'low',complexity:'trivial'},'gpt-6.2-sol','xhigh'],
  [{domain:'distributed',risk:'low',complexity:'trivial'},'gpt-6.2-sol','xhigh'],
  [{risk:'critical'},'gpt-6.2-sol','xhigh'],
  [{complexity:'critical'},'gpt-6.2-sol','xhigh'],
  ...['security','money','data'].map(domain=>[{domain,risk:'low',complexity:'trivial'},'gpt-6.2-sol','high']),
  [{domain:'unknown',risk:'low',complexity:'trivial'},'gpt-6.2-sol','high'],
];
for(const [input,model,effort] of cases)test(`routing ${JSON.stringify(input)}`,()=>assert.deepEqual(recommend(contract(input),catalog).recommended,{model,effort}));
test('overrides respect floors and never downgrade unavailable strong model',()=>{
 assert.equal(recommend(contract({risk:'critical',override:{model:'gpt-6-luna',effort:'low'}}),catalog).blocked,true);
 assert.equal(recommend(contract({risk:'critical'}),{...catalog,models:catalog.models.filter(m=>m.id!=='gpt-6.2-sol')}).blocked,true);
 assert.equal(recommend(contract(),{...catalog,models:catalog.models.filter(m=>m.id!=='gpt-6.2-sol')}).blocked,true);
 assert.deepEqual(recommend(contract({override:{model:'gpt-6.1-sol',effort:'medium'}}),catalog).recommended,{model:'gpt-6.1-sol',effort:'medium'});
 assert.equal(recommend(contract({override:{model:'gpt-6.1-sol',effort:'medium'}}),catalog).blocked,false);
 assert.equal(recommend(contract({risk:'critical',override:{model:'gpt-6.2-sol',effort:'xhigh'}}),catalog).blocked,false);
});

test('Astra and efforts above xhigh are blocked even when available',()=>{
 for(const model of ['gpt-6-astra','gpt-6.2-astra']) {
  assert.equal(recommend(contract({override:{model,effort:'xhigh'}}),catalog).blocked,true);
  assert.equal(recommend(contract({risk:'critical',override:{model,effort:'xhigh'}}),catalog).blocked,true);
 }
 for(const effort of ['max','ultra']) {
  assert.equal(recommend(contract({override:{model:'gpt-6.2-sol',effort}}),catalog).blocked,true);
 }
 for(const override of [{model:'gpt-6.1-sol',effort:'xhigh'},{model:'gpt-6.2-sol',effort:'high'}]) {
  assert.equal(recommend(contract({risk:'critical',override}),catalog).blocked,true);
 }
});

test('a legacy primary catalog cannot restore Astra routing',()=>{
 const legacy={...catalog,runtime:{...catalog.runtime,primaryModel:'gpt-6-astra'}};
 assert.deepEqual(recommend(contract(),legacy).recommended,{model:'gpt-6.2-sol',effort:'medium'});
 assert.deepEqual(recommend(contract({domain:'concurrency'}),legacy).recommended,{model:'gpt-6.2-sol',effort:'xhigh'});
});
test('uncertainty, predicates, specialization, project scope and fixed role bindings',()=>{
 const c=contract({risk:'low',complexity:'trivial',independentWorkstreams:['a','b']});
 assert.equal(recommend(c,catalog,{risk:'low',complexity:'trivial',domain:'general',confidence:.4}).recommended.effort,'high');
 const rec=recommend(c,catalog,undefined,[{name:'independent',probability:.95},{name:'sequential',probability:.1},{name:'specialist_review',probability:.9}]);
 assert.equal(rec.execution.strategy,'parallel_bounded');assert.equal(rec.execution.maxSpecialists,5);assert.equal(rec.requiredReviews[0].model,'gpt-6.1-sol');
 assert.equal(recommend(c,catalog,undefined,[{name:'complex_reasoning',probability:.9}]).recommended.effort,'high');
 const localCatalog={...catalog,
  specialists:[...catalog.specialists,{id:'fixture-money-reviewer',role:'project_specialist',project:'fixture-app',model:'gpt-6.1-sol',effort:'high',fixedBinding:true}],
  projectReviewPolicies:[{project:'fixture-app',domain:['money'],specialistIds:['fixture-money-reviewer']}]};
 assert.ok(recommend(contract({project:'fixture-app',domain:'money'}),localCatalog).requiredReviews.some(r=>r.specialistId==='fixture-money-reviewer'));
 assert.equal(recommend(contract({requiredReviews:['custom_money_reviewer']}),catalog).requiredReviews[0].fallback,true);
 assert.equal(recommend(contract({requiredReviews:['custom_money_reviewer']}),catalog).blocked,true);
});
test('legacy catalogs default to no project policy and local policies reference valid reviewers',()=>{
 const {projectReviewPolicies,...legacy}=catalog;
 assert.deepEqual(catalogSchema.parse(legacy).projectReviewPolicies,[]);
 assert.throws(()=>catalogSchema.parse({...catalog,projectReviewPolicies:[{project:'fixture-app',domain:['money'],specialistIds:['missing-reviewer']}]}),/project review policy references/);
});
test('a same-name roster with the wrong role cannot fulfill critical specialty',()=>{
 const bad={...catalog,specialists:catalog.specialists.map(s=>s.id==='security_reviewer'?{...s,role:'reviewer'}:s)};
 const result=recommend(contract({risk:'critical',domain:'security'}),bad);assert.equal(result.blocked,true);assert.ok(result.issues.some(x=>x.includes('security_reviewer')));
});

const research = (reasoningDepth, changes={}) => contract({
  domain:'research', risk:'low', complexity:'standard', requiredReviews:[],
  routingSignals:{workType:'bounded_research', reasoningDepth},
  ...changes,
});

test('approved work type selects a current family and depth independently raises effort', () => {
  const cases = [
    [research('direct', {complexity:'trivial'}), 'gpt-6-luna', 'low'],
    [research('direct'), 'gpt-6-luna', 'medium'],
    [research('deep'), 'gpt-6-luna', 'high'],
    [research('exceptional'), 'gpt-6-luna', 'xhigh'],
    [contract({domain:'frontend', routingSignals:{workType:'visual', reasoningDepth:'deep'}}), 'gpt-6.1-terra', 'high'],
    [contract({routingSignals:{workType:'implementation', reasoningDepth:'standard'}}), 'gpt-6.2-sol', 'medium'],
    [contract({routingSignals:{workType:'implementation', reasoningDepth:'deep'}}), 'gpt-6.2-sol', 'high'],
  ];
  for (const [input, model, effort] of cases) {
    assert.equal(input.override, undefined);
    const result = recommend(input, catalog);
    assert.equal(result.blocked, false);
    assert.deepEqual(result.recommended, {model, effort});
    assert.deepEqual(result.hardFloor, {model, effort});
    assert.ok(result.rationale.some(text => text.includes(input.routingSignals.workType) && text.includes(input.routingSignals.reasoningDepth)));
    assert.ok(result.rationale.some(text => text.toLowerCase().includes(model.split('-').at(-1))));
  }
});

test('risk, complex work and uncertainty take precedence over a cheaper family', () => {
  const cases = [
    [research('direct', {risk:'medium'}), 'medium', []],
    [research('direct', {risk:'high'}), 'high', ['reviewer']],
    [research('direct', {risk:'critical'}), 'xhigh', ['reviewer']],
    [research('deep', {complexity:'complex'}), 'high', ['reviewer']],
    [research('exceptional', {complexity:'critical'}), 'xhigh', ['reviewer']],
    ...['security','money','data'].map(domain => [research('direct', {domain}), 'high', ['reviewer','security_reviewer']]),
    ...['architecture','distributed','concurrency'].map(domain => [research('direct', {domain}), 'xhigh', ['reviewer','architecture_reviewer']]),
    [research('direct', {domain:'unknown'}), 'high', ['reviewer']],
    [research('direct', {complexity:'unknown'}), 'high', ['reviewer']],
  ];
  for (const [input, effort, roles] of cases) {
    const result = recommend(input, catalog);
    assert.deepEqual(result.recommended, {model:'gpt-6.2-sol', effort});
    for (const role of roles) assert.ok(result.requiredReviews.some(review => review.role === role));
  }
  const hints = {risk:'low', complexity:'standard', domain:'research', confidence:0.4};
  for (const classification of [hints, {...hints, confidence:1, domain:'unknown'}, {...hints, confidence:1, domain:'frontend'}]) {
    const result = recommend(research('direct'), catalog, classification);
    assert.equal(result.uncertainty, true);
    assert.deepEqual(result.recommended, {model:'gpt-6.2-sol', effort:'high'});
  }
  const paymentHints = {risk:'low', complexity:'trivial', domain:'money', confidence:1};
  const result = recommend(research('direct'), catalog, paymentHints);
  assert.deepEqual(result.recommended, {model:'gpt-6.2-sol', effort:'high'});
  assert.ok(result.requiredReviews.some(review => review.role === 'security_reviewer'));
  const override = {model:'gpt-6-luna', effort:'xhigh'};
  assert.equal(recommend(research('exceptional', {risk:'high', override}), catalog).blocked, true);
});

test('catalog gaps require an available same-family effort at or above the floor', () => {
  const withLunaEfforts = efforts => ({
    ...catalog, models:catalog.models.map(model => model.id === 'gpt-6-luna' ? {...model, efforts} : model),
  });
  const escalated = recommend(research('deep'), withLunaEfforts(['medium','xhigh','max']));
  assert.deepEqual(escalated.hardFloor, {model:'gpt-6-luna', effort:'high'});
  assert.deepEqual(escalated.recommended, {model:'gpt-6-luna', effort:'xhigh'});
  assert.equal(escalated.blocked, false);
  assert.ok(escalated.rationale.some(text => text.includes('lowest available effort')));
  for (const current of [
    withLunaEfforts(['medium','max']),
    {...catalog, models:catalog.models.filter(model => model.id !== 'gpt-6-luna')},
  ]) {
    const blocked = recommend(research('deep'), current);
    assert.equal(blocked.blocked, true);
    assert.ok(blocked.issues.some(issue => issue.includes('gpt-6-luna/high')));
  }
  const override = {model:'gpt-6-luna', effort:'high'};
  const blockedOverride = recommend(research('deep', {override}), withLunaEfforts(['xhigh']), undefined, undefined, {model:'gpt-6-luna', effort:'xhigh'});
  assert.equal(blockedOverride.blocked, true);
  assert.ok(blockedOverride.issues.some(issue => issue.includes('gpt-6-luna/high')));
});

test('unsupported routing signals are rejected rather than silently defaulting', () => {
  for (const routingSignals of [
    {workType:'bounded_research'},
    {reasoningDepth:'deep'},
    {workType:'implementation', reasoningDepth:'unknown'},
    {workType:'other', reasoningDepth:'deep'},
    {workType:'implementation', reasoningDepth:'deep', model:'gpt-6-astra'},
  ]) {
    assert.throws(() => contract({routingSignals}));
  }
});

test('Terra and older Sol do not satisfy the Sol 6.2/high money binding',()=>{
 for(const model of ['gpt-6.1-terra','gpt-6.1-sol']) {
  const draft=contract({domain:'money',override:{model,effort:'high'}});
  assert.equal(recommend(draft,catalog).blocked,true);
 }
 assert.equal(recommend(contract({domain:'money',override:{model:'gpt-6.2-sol',effort:'high'}}),catalog).blocked,false);
});
