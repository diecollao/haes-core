import { readFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { catalogSchema } from './schema.js';
import { RouterEngine, RouterError } from './engine.js';
import { toolSchemas } from './tools.js';

const {version:routerVersion} = createRequire(import.meta.url)('../package.json') as {version:string};

async function main() {
  const dataDir=process.env.TASK_ROUTER_DATA_DIR; const catalogPath=process.env.TASK_ROUTER_CATALOG_PATH;
  if(!dataDir || !catalogPath || !isAbsolute(dataDir) || !isAbsolute(catalogPath))throw new Error('CONFIGURATION_REQUIRED');
  const bytes=await readFile(catalogPath);if(bytes.byteLength>128000)throw new Error('INVALID_CATALOG');
  const catalog=catalogSchema.parse(JSON.parse(bytes.toString('utf8')));
  const requireHaes=process.env.TASK_ROUTER_REQUIRE_HAES==='1';
  const codexHome=process.env.TASK_ROUTER_CODEX_HOME;
  if(requireHaes && (!codexHome || !isAbsolute(codexHome)))throw new Error('CODEX_HOME_REQUIRED');
  const previousDataDir=process.env.TASK_ROUTER_PREVIOUS_DATA_DIR;
  if(previousDataDir && (!requireHaes || !codexHome || !isAbsolute(previousDataDir) ||
    relative(join(codexHome,'task-router','data-haes'),previousDataDir) ||
    relative(join(codexHome,'task-router','data-haes-v2'),dataDir))) throw new Error('INVALID_STATE_MIGRATION_PATH');
  const engine=new RouterEngine(dataDir,catalog,{liveEnabled:!requireHaes && process.env.TASK_ROUTER_LIVE_ENABLED==='1',billingApproved:!requireHaes && process.env.TASK_ROUTER_BILLING_APPROVED==='1',apiKey:requireHaes?undefined:process.env.TASK_ROUTER_API_KEY},fetch,{requireHaes,codexHome,previousDataDir});
  await engine.store.read(); // Fail closed before serving if existing state is corrupt.
  const server=new McpServer({name:'decision-task-router',version:routerVersion},{maxToolInputElements:5000});
  for(const [name,schema] of Object.entries(toolSchemas)) {
    server.registerTool(name,{description:`${name.replaceAll('_',' ')}. Records local contractual workflow. Native spawning stays in Codex.`,inputSchema:schema,annotations:{readOnlyHint:['routing_status','inspect_plan','inspect_candidate','inspect_scope_authorization','inspect_human_decision','worktree_status'].includes(name),destructiveHint:name==='worktree_cleanup',openWorldHint:name==='worktree_cleanup'||(name==='classify_task'&&!requireHaes)}},async (args:any)=>{
      try {
        // Parse strictly again, rather than allowing the SDK to strip unknown keys.
        const normalized=schema.parse(args);
        if(Buffer.byteLength(JSON.stringify(normalized))>65536)throw new RouterError('INPUT_TOO_LARGE');
        const value=await engine.call(name,normalized);
        return {content:[{type:'text' as const,text:JSON.stringify(value)}],structuredContent:value};
      } catch(error) {
        // Validation messages can contain caller text; return only stable redacted codes.
        const code=error instanceof RouterError?error.code:(error as {code?:string})?.code;
        const safeCode=typeof code==='string' && /^[A-Z_]{1,50}$/.test(code)?code:'REQUEST_REJECTED';
        return {isError:true,content:[{type:'text' as const,text:JSON.stringify({ok:false,error:safeCode})}]};
      }
    });
  }
  await server.connect(new StdioServerTransport());
}
main().catch(()=>{process.stderr.write('task-router: startup failed; verify local configuration and state integrity.\n');process.exitCode=1;});
