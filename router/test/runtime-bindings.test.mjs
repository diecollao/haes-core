import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { RouterEngine } from '../dist/engine.js';
import { recommend } from '../dist/policy.js';
import { catalogSchema } from '../dist/schema.js';
import { catalog, contract } from './fixtures.mjs';

const roleCatalog = changes => catalogSchema.parse({
  ...catalog,
  models:[...catalog.models,{id:'claude-sonnet',efforts:['medium','high','xhigh']}],
  haesRolePolicy:{lead:{model:'claude-sonnet',effort:'medium'},
    escalation:{model:'gpt-6.2-sol',effort:'xhigh'}},
  ...changes,
});

test('configured HAES Lead binding routes material work and explicit critical escalation',()=>{
  const custom=roleCatalog({runtime:{...catalog.runtime,primaryModel:'claude-sonnet',primaryEffort:'high'}});
  const material=contract({haes:{worktree:'C:/repo',baseRevision:'a'.repeat(40)}});
  assert.deepEqual(recommend(material,custom).recommended,{model:'claude-sonnet',effort:'medium'});
  assert.deepEqual(recommend(contract({...material,risk:'critical'}),custom).recommended,
    {model:'gpt-6.2-sol',effort:'xhigh'});
  assert.equal(recommend(material,custom).blocked,false);
});

test('configured Principal inherits the available session model and effort',()=>{
  const custom=roleCatalog({runtime:{...catalog.runtime,primaryModel:'claude-sonnet',primaryEffort:'high'}});
  assert.equal(custom.runtime.primaryModel,'claude-sonnet');
  assert.equal(custom.runtime.primaryEffort,'high');
});

test('custom policy accepts an available session-inherited Principal when catalog defaults are absent',async t=>{
  const custom=roleCatalog({runtime:{maxConcurrentAgents:6,nestedSupportVerified:true}});
  const directory=await mkdtemp(join(tmpdir(),'haes-runtime-binding-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const engine=new RouterEngine(directory,custom,{liveEnabled:false,billingApproved:false});
  await engine.call('create_task',{taskId:'custom-principal',contract:contract()});
  const registered=await engine.call('register_evaluator',{taskId:'custom-principal',evaluator:{
    agentId:'principal',sessionId:'primary-session',model:'claude-sonnet',effort:'high',evidenceRef:'session:inherited',
  }});
  assert.equal(registered.task.evaluator.model,'claude-sonnet');
});

test('role bindings must exist in the catalog and escalation cannot lower effort',()=>{
  assert.throws(()=>roleCatalog({haesRolePolicy:{lead:{model:'missing',effort:'medium'}}}),/HAES role binding unavailable/);
  assert.throws(()=>roleCatalog({haesRolePolicy:{lead:{model:'claude-sonnet',effort:'high'},
    escalation:{model:'gpt-6.2-sol',effort:'medium'}}}),/escalation effort/);
});

test('legacy catalogs retain their original Codex routing policy',()=>{
  assert.deepEqual(recommend(contract({haes:{worktree:'C:/repo',baseRevision:'a'.repeat(40)}}),catalog).recommended,
    {model:'gpt-6.2-sol',effort:'xhigh'});
  assert.deepEqual(recommend(contract(),catalog).recommended,{model:'gpt-6.2-sol',effort:'medium'});
});
