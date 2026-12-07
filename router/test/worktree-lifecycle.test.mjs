import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RouterEngine } from '../dist/engine.js';
import { eligiblePrune, verifyPublication, safeGit } from '../dist/worktree-lifecycle.js';
import { listGitWorktrees } from '../dist/worktree-git.js';
import { catalog, contract, evaluator, execution } from './fixtures.mjs';

const taskId='fixture';
const owner='01a2275a-c000-7000-8000-000000000002';
const call=(engine,name,args={})=>engine.call(name,{taskId,...args});
const missing=path=>assert.rejects(access(path),{code:'ENOENT'});
function git(cwd,...args) {
  return execFileSync('git',['-C',cwd,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid',
    '-c','commit.gpgsign=false','-c','core.hooksPath=NUL',...args],{encoding:'utf8'}).trim();
}

async function setup(t) {
  const home=await realpath(await mkdtemp(join(tmpdir(),'haes-wt-engine-')));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const repo=join(home,'repo'), remote=join(home,'remote'), data=join(home,'state');
  await mkdir(repo);
  git(repo,'init','-q','-b','main');
  await writeFile(join(repo,'original.txt'),'base\n');
  await writeFile(join(repo,'.gitignore'),'node_modules/\n');
  git(repo,'add','--all');git(repo,'commit','-qm','fixture');
  const head=git(repo,'rev-parse','HEAD');
  git(repo,'clone','-q','--bare','--shared',repo,remote);
  git(repo,'remote','add','origin',remote);
  let active=false;
  const options={requireHaes:true,codexHome:home,worktreeRoot:join(home,'managed'),
    observeUser:async()=>({source:'local_transcript',threadId:owner,itemLine:1}),
    observeWorktreeOwner:()=>active?'ACTIVE':'CLEAR',
    observeOpenFiles:()=>({activity:'CLEAR',logicalBytes:123,allocatedBytes:4096}),
  };
  const restart=()=>new RouterEngine(data,catalog,{liveEnabled:false,billingApproved:false},fetch,options);
  const router=restart();
  const created=await call(router,'create_task',{contract:contract({haes:{worktree:repo,baseRevision:head},requiredReviews:[]})});
  await call(router,'register_evaluator',{evaluator});
  await call(router,'approve_scope',{contractHash:created.contractHash,approvalPhrase:created.approvalPhrase,userMessageRef:'native:'+owner});
  await call(router,'recommend_execution');
  await call(router,'reserve_capacity',{reservationId:'lead',agentId:'impl'});
  await call(router,'mark_spawn_attempt',{reservationId:'lead'});
  await call(router,'bind_reservation',{reservationId:'lead',observation:{status:'running',source:'caller_report',at:new Date().toISOString(),nativeRef:owner,evidenceRef:'fixture:spawn'}});
  await call(router,'register_execution',{execution:execution({nativeAgentRef:owner,effort:'xhigh'})});
  const publication={remote:'origin',ref:'refs/heads/main',commit:head};
  const allocate=async(id='checkout',artifactArea=false)=>(await call(router,'worktree_allocate',{worktreeId:id,agentId:'impl',artifactArea})).worktree;
  const seal=id=>call(router,'worktree_seal',{worktreeId:id});
  return {router,restart,repo,remote,head,allocate,seal,publication,setActive:value=>{active=value;}};
}

test('verified local remote, dry-run, cleanup of Git worktree and owned artifacts, and idempotent restart',async t=>{
  const f=await setup(t);
  const checkout=await f.allocate('build',true);
  const retry=await f.allocate('build',true);
  assert.equal(checkout.path,retry.path);
  await writeFile(join(checkout.artifactPath,'generated.bin'),'artifact');
  await f.seal('build');
  const preview=await call(f.router,'worktree_cleanup',{mode:'dry-run',publication:f.publication});
  assert.equal(preview.worktrees[0].classification,'SAFE_TO_REMOVE');
  await access(checkout.path);
  const cleaned=await call(f.restart(),'worktree_cleanup',{mode:'apply',publication:f.publication});
  assert.equal(cleaned.worktrees[0].cleanup,'removed');
  await missing(checkout.path); await missing(checkout.artifactPath);await access(f.repo);
  assert.ok(!git(f.repo,'worktree','list','--porcelain').includes(checkout.path.replaceAll('\\','/')));
  assert.equal((await call(f.restart(),'worktree_cleanup',{mode:'apply'})).worktrees[0].reason,'already_removed');
  assert.equal(git(f.repo,'rev-parse',`refs/haes/published-worktrees/${f.head}`),f.head);
});

test('active and ignored-file worktrees are retained; an observed push survives restart',async t=>{
  const f=await setup(t);
  const checkout=await f.allocate('held');
  await f.seal('held');
  f.setActive(true);
  const blocked=await call(f.router,'worktree_cleanup',{mode:'apply',publication:f.publication});
  assert.equal(blocked.worktrees[0].classification,'ACTIVE');
  assert.equal((await call(f.restart(),'worktree_status')).worktrees[0].publication.commit,f.head);
  await mkdir(join(checkout.path,'node_modules'));
  await writeFile(join(checkout.path,'node_modules','preserve.txt'),'local data');
  f.setActive(false);
  const checked=await call(f.restart(),'worktree_cleanup',{mode:'apply'});
  assert.equal(checked.worktrees[0].classification,'DIRTY_WORKTREE');
  await access(join(checkout.path,'node_modules','preserve.txt'));
});

test('a claimed but unverified remote ref leaves the checkout intact',async t=>{
  const f=await setup(t);
  const checkout=await f.allocate();
  await f.seal('checkout');
  const refused=await call(f.router,'worktree_cleanup',{mode:'apply',publication:{...f.publication,ref:'refs/heads/absent'}});
  assert.equal(refused.worktrees[0].classification,'UNKNOWN');
  assert.equal(refused.worktrees[0].reason,'remote_publication_unverified');
  await access(checkout.path);
});

test('restart completes the cleanup journal after the Git removal happened before the store commit',async t=>{
  const f=await setup(t);
  const checkout=await f.allocate('resume',true);
  await writeFile(join(checkout.artifactPath,'cache.txt'),'generated');
  await f.seal('resume');
  const proof=verifyPublication(f.repo,f.publication);
  await f.router.store.transact(undefined,db=>{
    const record=db.tasks[taskId].worktrees[0];
    record.cleanup='removing';record.publication=proof;record.integration='included_in_published_tip';
    return db;
  });
  safeGit(f.repo,['worktree','remove','--',checkout.path]);
  const recovered=await call(f.restart(),'worktree_cleanup',{mode:'apply'});
  assert.equal(recovered.worktrees[0].reason,'resume_cleanup');
  assert.equal(recovered.worktrees[0].cleanup,'removed');
  await missing(checkout.artifactPath);
});

test('restart revalidates different saved publication receipts for two sealed worktrees',async t=>{
  const f=await setup(t);
  const first=await f.allocate('first');
  const second=await f.allocate('second');
  await f.seal('first');await f.seal('second');
  git(f.remote,'update-ref','refs/heads/second',f.head);
  const proofs=[verifyPublication(f.repo,f.publication),verifyPublication(f.repo,{...f.publication,ref:'refs/heads/second'})];
  await f.router.store.transact(undefined,db=>{
    db.tasks[taskId].worktrees.forEach((record,index)=>{record.publication=proofs[index];});
    return db;
  });
  const applied=await call(f.restart(),'worktree_cleanup',{mode:'apply'});
  assert.deepEqual(applied.worktrees.map(item=>item.cleanup),['removed','removed']);
  await missing(first.path);await missing(second.path);
});

test('prune preserves unrelated stale metadata and accepts an exact journaled orphan',async t=>{
  const f=await setup(t);
  const known=await f.allocate('prune');
  const unrelated=join(await realpath(f.repo),'..','unrelated');
  git(f.repo,'worktree','add','--detach','--',unrelated,f.head);
  const common=await realpath(join(f.repo,'.git','worktrees'));
  const strayAdmin=join(common,'unrelated');
  // Simulate an interrupted external removal exclusively inside this test fixture.
  await rm(known.path,{recursive:true,force:true});
  await rm(unrelated,{recursive:true,force:true});
  assert.equal(eligiblePrune(f.repo,[{path:known.path,gitDir:known.gitDir}]),false);
  await access(strayAdmin);
  assert.equal(listGitWorktrees(f.repo).filter(item=>item.prunable).length,2);
  assert.equal(eligiblePrune(f.repo,[{path:known.path,gitDir:known.gitDir},{path:unrelated,gitDir:strayAdmin}]),true);
  assert.equal(listGitWorktrees(f.repo).length,1);
});
