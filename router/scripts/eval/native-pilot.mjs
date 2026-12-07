import { NativeRpc } from '../native-rpc.mjs';

const design = process.argv[2];
if (!['A','B','C','D'].includes(design) || !process.argv.includes('--run')) throw new Error('Use A|B|C|D --run with the existing Codex subscription.');
const prefix = 'Synthetic Codex infrastructure fixture. Work entirely in memory. Do not use shell, files, MCP, web, or private data. Results are string pairs for two independent sample units. Unit left is defined to equal the sum 2+3. Unit right is defined to equal the sum 4+5. Merge sums them. Use only the required native collaboration actions. ';
const childMode = {
  B:'Work directly on both units.',
  C:'Spawn exactly one clean-context gpt-6-luna/low explorer to restate the two formulas, then compute both sums yourself. Wait for completion.',
  D:'Use a tiny DAG: left and right are independent, merge depends on both. Spawn exactly two clean-context gpt-6-luna/low workers in parallel, one computes left and the other right, then integrate. Await one completion event per batch as needed.',
};
const expected='HAES_PILOT_OK 5 9 14';
const assignment=design==='A' ? `Compute both units directly and return exactly ${expected} if correct.`
  : `Spawn exactly one Engineering Lead using gpt-6.2-sol/xhigh, new context. Pass the formulas and this assignment: ${childMode[design]} Return left, right and merge, plus which requested native tools succeeded. Initially report merge as 99 as a synthetic defect. When the primary follows up, correct just merge. Independently verify the lead. Reject the first result and follow up the same lead once, never replace it. If binding, spawning, nested workers or follow-up is unsupported, report HAES_PILOT_BLOCKED. If fully exercised and corrected return exactly ${expected}.`;

const rpc = new NativeRpc(process.env.CODEX_EXECUTABLE || 'codex.exe',[
  '-c','features.apps=false','-c','features.plugins=false','-c','features.hooks=false',
  '-c','features.memories=false','-c','features.shell_tool=false','-c','project_doc_max_bytes=0',
  '-c','mcp_servers.node_repl.enabled=false','-c','mcp_servers.supermemory.enabled=false','-c','mcp_servers.task-router.enabled=false',
]);
const started=Date.now();
let threadId;
let turnId;
try {
  await rpc.initialize();
  const start=await rpc.request('thread/start',{cwd:process.cwd(),model:'gpt-6.2-sol',ephemeral:false,sandbox:'read-only',approvalPolicy:'never',
    config:{model_reasoning_effort:'xhigh','agents.max_concurrent_threads_per_session':6,'agents.max_depth':2}});
  threadId=start.thread.id;
  const turn=await rpc.request('turn/start',{threadId,model:'gpt-6.2-sol',effort:'xhigh',input:[{type:'text',text:prefix+assignment}]});
  turnId=turn.turn.id;
  const completed=await rpc.waitFor(event=>event.method==='turn/completed' && event.params?.threadId===threadId,180000);
  const root=await rpc.request('thread/read',{threadId,includeTurns:true});
  const children=await rpc.request('thread/list',{ancestorThreadId:threadId,limit:10});
  const items=root.thread.turns.flatMap(entry=>entry.items);
  const final=items.filter(item=>item.type==='agentMessage').at(-1);
  const actions=items.filter(item=>item.type==='collabAgentToolCall').map(item=>({tool:item.tool,status:item.status,receiverThreadIds:item.receiverThreadIds,model:item.model,reasoningEffort:item.reasoningEffort}));
  const usage=rpc.events.filter(event=>event.method==='thread/tokenUsage/updated'&&event.params?.threadId===threadId).at(-1)?.params?.tokenUsage?.total ?? null;
  console.log(JSON.stringify({design,threadId,turnId,turnStatus:completed.params.turn.status,latencyMs:Date.now()-started,resultMatched:final?.text?.trim()===expected,
    rootBinding:{model:start.model,effort:start.reasoningEffort},actions,descendants:children.data.map(child=>({id:child.id,agentRole:child.agentRole,parentThreadId:child.parentThreadId})),rootTokenUsage:usage,billedCost:null}));
} catch(error) {
  if(threadId && turnId)await rpc.request('turn/interrupt',{threadId,turnId},5000).catch(()=>{});
  console.error(JSON.stringify({design,status:'incomplete',error:error instanceof Error?error.message:'unknown'}));
  process.exitCode=1;
} finally {
  rpc.close();
}
