import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyDecision,requestBody } from '../dist/decisions.js';
import { domain } from '../dist/schema.js';
import { contract } from './fixtures.mjs';
const config={liveEnabled:true,billingApproved:true,apiKey:'test-only-secret-never-live',timeoutMs:60,maxRetries:1};
function answer() {
 return {model:'gpt-6-luna',answers:[
  {type:'choice',name:'complexity',choice:'standard',confidence:.95,probabilities:['trivial','standard','complex','critical','unknown'].map(value=>({value,probability:value==='standard'?1:0}))},
  {type:'choice',name:'specialization',choice:'backend',confidence:.95,probabilities:domain.options.map(value=>({value,probability:value==='backend'?1:0}))},
  {type:'score',name:'risk',score:1,confidence:.95,probabilities:['low','medium','high','critical'].map((label,value)=>({value,label,probability:value===1?1:0}))},
  ...['independent','sequential','specialist_review','complex_reasoning'].map(name=>({type:'predicate',name,probability:.1})),
 ],usage:{input_tokens:100,input_tokens_details:{cached_tokens:20,cache_write_tokens:10},output_tokens:0,output_tokens_details:{reasoning_tokens:0},total_tokens:100}};
}
const response=(data=answer())=>new Response(JSON.stringify(data),{status:200});
test('all three live gates required; no fabricated offline API answer',async()=>{
 for(const change of [{liveEnabled:false},{billingApproved:false},{apiKey:undefined}]) {
  let calls=0;const r=await classifyDecision(contract(),{...config,...change},async()=>{calls++;throw Error();});
  assert.equal(calls,0);assert.equal(r.source,'offline_policy');assert.equal(r.hints,undefined);
 }
});
test('minimal bounded Decisions schema and strict normalized output with distributions/cost estimate',async()=>{
 let captured;const r=await classifyDecision(contract({constraints:['Keep public API'],deliverables:['module'],requiredValidation:['unit test']}),config,async(url,options)=>{captured={url,options};return response();});
 assert.equal(captured.url,'https://api.openai.com/v1/decisions');assert.equal(captured.options.redirect,'error');
 const body=JSON.parse(captured.options.body);assert.equal(body.model,'gpt-6-luna');assert.equal(body.questions.length,7);assert.ok(body.questions.every(q=>q.instructions));
 assert.ok(body.questions.find(q=>q.type==='score').levels.every(l=>l.description));assert.ok(body.questions.find(q=>q.name==='specialization').choices.some(c=>c.value==='unknown'));
 assert.ok(JSON.parse(body.input).constraints.includes('Keep public API'));assert.equal(r.answers.length,7);assert.equal(r.hints.domain,'backend');
 assert.equal(r.estimatedCostUsd,(70*.1+20*.01+10*.125)/1e6);assert.equal(r.costIsEstimate,true);assert.equal(r.attempts,1);
 assert.ok(Buffer.byteLength(JSON.stringify(requestBody(contract())))<16000);
});
test('only transient status retries with bounded count; auth failures redact provider body',async()=>{
 let calls=0;const r=await classifyDecision(contract(),config,async()=>{calls++;return calls===1?new Response('transient-secret',{status:429}):response();});assert.equal(calls,2);assert.equal(r.usageMayExcludeFailedAttempts,true);
 calls=0;await assert.rejects(classifyDecision(contract(),config,async()=>{calls++;return new Response('token test-only-secret-never-live prompt',{status:401});}),e=>e.code==='AUTHENTICATION_FAILED' && !e.message.includes('secret'));assert.equal(calls,1);
 calls=0;await assert.rejects(classifyDecision(contract(),{...config,maxRetries:99},async()=>{calls++;return new Response('no',{status:503});}),e=>e.code==='PROVIDER_ERROR');assert.equal(calls,3);
});
test('network timeout is bounded and never leaks request/key text',async()=>{
 const keepAlive=setInterval(()=>{},1000);
 let calls=0;const started=Date.now();try {await assert.rejects(classifyDecision(contract(),config,async(_url,options)=>{calls++;return new Promise((_,reject)=>{options.signal.addEventListener('abort',()=>reject(new Error('secret test-only-secret-never-live')),{once:true});});}),e=>e.code==='NETWORK_OR_TIMEOUT' && !e.message.includes('secret'));} finally {clearInterval(keepAlive);}
 assert.equal(calls,2);assert.ok(Date.now()-started<2000);
});
test('refusal, malformed JSON, duplicate questions, invalid probabilities/usage fail closed',async()=>{
 const inputs=[];const refused=answer();refused.answers[0]={type:'refusal',name:'complexity'};inputs.push([refused,'REFUSAL']);
 const dup=answer();dup.answers[6]=dup.answers[5];inputs.push([dup,'INVALID_RESPONSE']);
 const prob=answer();prob.answers[0].probabilities[0].probability=.8;inputs.push([prob,'INVALID_RESPONSE']);
 const score=answer();score.answers[2].score=2;inputs.push([score,'INVALID_RESPONSE']);
 const usage=answer();usage.usage.total_tokens=99;inputs.push([usage,'INVALID_USAGE']);
 for(const [data,code]of inputs)await assert.rejects(classifyDecision(contract(),config,async()=>response(data)),e=>e.code===code);
 await assert.rejects(classifyDecision(contract(),config,async()=>new Response('not-json-secret')),e=>e.code==='INVALID_RESPONSE');
 await assert.rejects(classifyDecision(contract(),config,async()=>new Response('x'.repeat(70000))),e=>e.code==='INVALID_RESPONSE');
});
