import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { contract,evaluator,execution } from './fixtures.mjs';
test('real stdio MCP initialize/list/call approval/route/start/status protocol',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'router-stdio-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const catalogPath=resolve('config/runtime-catalog.json');
 const transport=new StdioClientTransport({command:process.execPath,args:['--preserve-symlinks','--preserve-symlinks-main',resolve('dist/index.js')],env:{PATH:process.env.PATH??'',SystemRoot:process.env.SystemRoot??'',TEMP:tmpdir(),TMP:tmpdir(),TASK_ROUTER_DATA_DIR:join(directory,'data'),TASK_ROUTER_CATALOG_PATH:catalogPath,TASK_ROUTER_LIVE_ENABLED:'0',TASK_ROUTER_BILLING_APPROVED:'0'},stderr:'pipe'});
 let stderr='';transport.stderr?.on('data',chunk=>stderr+=chunk);
 const client=new Client({name:'task-router-tests',version:'1.0.0'});t.after(()=>client.close());await client.connect(transport);
 const list=await client.listTools();const names=list.tools.map(tool=>tool.name);
 for(const name of ['approve_scope','inspect_scope_authorization','authorize_scope','inspect_candidate','reserve_capacity',
   'submit_plan','record_human_decision','inspect_human_decision','record_natural_human_decision']) assert.ok(names.includes(name),name);
 assert.ok(names.every(name=>!['execute','transition','spawn_agent','read_file'].includes(name)));
 const call=async(name,args)=>{const result=await client.callTool({name,arguments:args});assert.equal(result.isError,undefined);return JSON.parse(result.content[0].text);};
 const created=await call('create_task',{taskId:'protocol',contract:contract()});
 await call('register_evaluator',{taskId:'protocol',evaluator});
 await call('approve_scope',{taskId:'protocol',contractHash:created.contractHash,approvalPhrase:created.approvalPhrase,userMessageRef:'test:user-approval'});
 const route=await call('recommend_execution',{taskId:'protocol'});
 assert.deepEqual(route.task.recommendation.recommended,{model:'gpt-6.2-sol',effort:'medium'});
 assert.equal(route.task.evaluator.model,'gpt-6.2-sol');
 await call('register_execution',{taskId:'protocol',execution:execution()});
 const status=await call('routing_status',{taskId:'protocol'});assert.equal(status.task.state,'IMPLEMENTING');
 assert.doesNotMatch(stderr,/startup failed|credentials|API_KEY/i);
 const bad=await client.callTool({name:'create_task',arguments:{taskId:'../outside'}});assert.equal(bad.isError,true);

 const routes = [
  ['research-deep', {domain:'research', risk:'low'}, {workType:'bounded_research', reasoningDepth:'deep'}, 'gpt-6-luna', 'high'],
  ['research-exceptional', {domain:'research', risk:'low'}, {workType:'bounded_research', reasoningDepth:'exceptional'}, 'gpt-6-luna', 'xhigh'],
  ['visual', {domain:'frontend'}, {workType:'visual', reasoningDepth:'deep'}, 'gpt-6.1-terra', 'high'],
  ['critical', {domain:'concurrency'}, {workType:'implementation', reasoningDepth:'direct'}, 'gpt-6.2-sol', 'xhigh'],
 ];
 const createTool = list.tools.find(tool => tool.name === 'create_task');
 const submitTool = list.tools.find(tool => tool.name === 'submit_contract');
 for (const tool of [createTool, submitTool]) {
  const schema = tool.inputSchema.properties.contract.properties.routingSignals;
  assert.deepEqual(schema.required, ['workType','reasoningDepth']);
  assert.ok(schema.properties.reasoningDepth.enum.includes('exceptional'));
  assert.ok(!tool.inputSchema.properties.contract.required.includes('routingSignals'));
 }

 for (const [taskId, fields, routingSignals, model, effort] of routes) {
  const input = contract({...fields, routingSignals});
  const draft = await call('create_task',{taskId,contract:input});
  assert.deepEqual(draft.task.contract.routingSignals,routingSignals);
  await call('register_evaluator',{taskId,evaluator});
  await call('approve_scope',{taskId,contractHash:draft.contractHash,approvalPhrase:draft.approvalPhrase,userMessageRef:'test:user-approval'});
  const classified = await call('classify_task',{taskId});
  assert.equal(classified.task.classification.source,'offline_policy');
  assert.equal(classified.task.classification.estimatedCostUsd,0);
  const recommendation = (await call('recommend_execution',{taskId})).task.recommendation;
  assert.equal(recommendation.blocked,false);
  assert.deepEqual(recommendation.recommended,{model,effort});
  assert.ok(recommendation.rationale.some(text => text.includes(routingSignals.reasoningDepth)));
  if (taskId === 'critical') assert.ok(recommendation.requiredReviews.some(review => review.requiredRole === 'architecture_reviewer'));
  const start = await call('register_execution',{taskId,execution:execution({agentId:taskId,sessionId:taskId+'-session',model,effort})});
  assert.equal(start.task.state,'IMPLEMENTING');
 }
 assert.doesNotMatch(stderr,/startup failed|credentials|API_KEY/i);
});
