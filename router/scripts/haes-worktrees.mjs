#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RouterEngine } from '../dist/engine.js';
import { catalogSchema } from '../dist/schema.js';

const [action, taskId, remote, ref, commit] = process.argv.slice(2);
const codexHome=process.env.CODEX_HOME||join(homedir(),'.codex');
if(action==='inventory') {
  const script=fileURLToPath(new URL('./worktree-inventory.py',import.meta.url));
  const result=spawnSync('python',['-B',script,'--codex-home',codexHome,...process.argv.slice(3)],{stdio:'inherit',windowsHide:true});
  process.exitCode=result.status??1;
} else {
  try {
    if(!['status','dry-run','apply'].includes(action) || !taskId || [remote,ref,commit].filter(Boolean).length%3!==0) {
      throw new Error('WORKTREE_USAGE');
    }
    const catalog=catalogSchema.parse(JSON.parse(await readFile(new URL('../config/runtime-catalog.json',import.meta.url),'utf8')));
    const store=process.env.TASK_ROUTER_DATA_DIR||join(codexHome,'task-router','data-haes');
    const router=new RouterEngine(store,catalog,{liveEnabled:false,billingApproved:false},fetch,{requireHaes:true,codexHome});
    const answer=action==='status'?await router.call('worktree_status',{taskId}):
      await router.call('worktree_cleanup',{taskId,mode:action,...(remote?{publication:{remote,ref,commit}}:{})});
    console.log(JSON.stringify(answer,null,2));
  } catch(error) {
    console.error({error:/^WORKTREE_[A-Z_]+$/.test(error.message)?error.message:'WORKTREE_REQUEST_FAILED',
      usage:'inventory [options] | status TASK | dry-run TASK [REMOTE REF COMMIT] | apply TASK [REMOTE REF COMMIT]'});
    process.exitCode=1;
  }
}
