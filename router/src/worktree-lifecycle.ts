import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { inspectGitWorktree, listGitWorktrees, type GitCommandRunner } from './worktree-git.js';

const identity = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/);
const oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const drivePath = /^[a-z]:[\\/]/i;
export const publicationRequest = z.object({
  remote: identity,
  ref: z.string().max(240).regex(/^refs\/heads\/[A-Za-z0-9][A-Za-z0-9_.\/-]*$/),
  commit: oid,
}).strict();
const published = publicationRequest.extend({ remoteTip:oid,endpointHash:oid,verifiedAt:z.string() });
export const managedWorktreeSchema = z.object({
  id:identity, path:z.string(), repoRoot:z.string(), commonDir:z.string(), gitDir:z.string().optional(),
  directoryIdentity:z.string().optional(), baseCommit:oid, branch:z.string().nullable(),
  taskId:identity, contractHash:oid, contractVersion:z.number().int().positive(),
  agentId:identity, nativeOwnerId:z.string(), createdAt:z.string(), sealedAt:z.string().optional(),
  artifactPath:z.string().optional(), artifactIdentity:z.string().optional(),
  cleanup:z.enum(['allocating','open','sealed','removing','removed']),
  integration:z.enum(['pending','included_in_published_tip']).default('pending'),
  publication:published.optional(), removedAt:z.string().optional(),
}).strict();
export type ManagedWorktree = z.infer<typeof managedWorktreeSchema>;
export type Publication = z.infer<typeof published>;
export type Activity = 'CLEAR'|'ACTIVE'|'UNKNOWN';
export type WorktreeClassification = 'SAFE_TO_REMOVE'|'UNPUBLISHED_WORK'|'DIRTY_WORKTREE'|'ACTIVE'|'USER_OWNED'|'UNKNOWN';

export const worktreeToolSchemas = {
  worktree_allocate:z.object({taskId:identity,worktreeId:identity,agentId:identity,artifactArea:z.boolean().default(false)}).strict(),
  worktree_seal:z.object({taskId:identity,worktreeId:identity}).strict(),
  worktree_status:z.object({taskId:identity}).strict(),
  worktree_cleanup:z.object({taskId:identity,mode:z.enum(['dry-run','apply']),publication:publicationRequest.optional()}).strict(),
};

function gitEnvironment() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.toUpperCase().startsWith('GIT_')));
  return {...env,LC_ALL:'C',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',GIT_CONFIG_NOSYSTEM:'1'};
}

function gitArgs(cwd:string,args:string[]) {
  return [
    '--no-replace-objects','--no-optional-locks','-C',cwd,'-c','core.fsmonitor=false','-c','core.hooksPath=NUL',
    '-c','protocol.ext.allow=never',...args,
  ];
}
function runGit(cwd:string,args:string[],useInstalledCredentials=false) {
  const env=gitEnvironment();
  if(useInstalledCredentials)delete (env as NodeJS.ProcessEnv).GIT_CONFIG_NOSYSTEM;
  return execFileSync('git',gitArgs(cwd,args),{
    encoding:'buffer',stdio:['ignore','pipe','pipe'],windowsHide:true,env,timeout:30000,maxBuffer:8*1024*1024,
  });
}
export const safeGit:GitCommandRunner = (cwd,args)=>runGit(cwd,args);
const gitText = (cwd:string,args:string[])=>safeGit(cwd,args).toString('utf8').trim();
const stripWinPrefix = (path:string)=>path.replace(/^\\\\\?\\/,'');
const pathKey = (path:string)=>process.platform==='win32'?resolve(stripWinPrefix(path)).toLowerCase():resolve(path);
const samePath=(a:string,b:string)=>pathKey(a)===pathKey(b);
export function nativeId(value:string|undefined) {
  const id=value?.replace(/^native:/,'');
  return id && uuid.test(id)?id.toLowerCase():undefined;
}

export function repoIdentity(worktree:string) {
  if(!isAbsolute(worktree))throw new Error('WORKTREE_ABSOLUTE_PATH_REQUIRED');
  const repoRoot=realpathSync.native(worktree);
  const top=realpathSync.native(gitText(repoRoot,['rev-parse','--show-toplevel']));
  const commonDir=realpathSync.native(gitText(repoRoot,['rev-parse','--path-format=absolute','--git-common-dir']));
  if(!samePath(repoRoot,top))throw new Error('WORKTREE_EXACT_ROOT_REQUIRED');
  return {repoRoot,commonDir};
}
export function directoryId(path:string) {
  const stat=lstatSync(path,{bigint:true});
  if(!stat.isDirectory() || stat.isSymbolicLink() || !samePath(realpathSync.native(path),path))throw new Error('WORKTREE_UNSAFE_DIRECTORY');
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}
export function directChild(root:string,path:string) {
  if(!samePath(root,dirname(path)) || !isAbsolute(path))throw new Error('WORKTREE_PATH_OUTSIDE_MANAGED_ROOT');
}
export function missingPath(path:string) {
  try {lstatSync(path);return false;}
  catch(error) {
    if((error as NodeJS.ErrnoException).code === 'ENOENT')return true;
    throw error;
  }
}

export function createManagedCheckout(record:ManagedWorktree, root:string) {
  directChild(root,record.path);
  if(record.artifactPath)directChild(root,record.artifactPath);
  if(!samePath(realpathSync.native(dirname(root)),dirname(root)))throw new Error('WORKTREE_UNSAFE_MANAGED_ROOT');
  mkdirSync(root,{recursive:true});
  directoryId(root);
  if(missingPath(record.path))safeGit(record.repoRoot,['worktree','add','--detach','--',record.path,record.baseCommit]);
  const checkout=inspectGitWorktree(record.repoRoot,record.path,{runner:safeGit});
  if(!checkout.exists || !checkout.registered || checkout.isMain || checkout.locked || checkout.prunable ||
     checkout.junctionOrSymlink || !checkout.gitDir || checkout.head!==record.baseCommit || checkout.branch!==record.branch ||
     !samePath(checkout.commonDir,record.commonDir) || Object.values(checkout.dirty).some(Boolean))throw new Error('WORKTREE_ALLOCATION_UNVERIFIED');
  const artifact = record.artifactPath;
  if(artifact) {
    if(missingPath(artifact))mkdirSync(artifact);
    if(readdirSync(artifact).length)throw new Error('WORKTREE_ARTIFACT_ALLOCATION_UNVERIFIED');
  }
  return {...record,gitDir:checkout.gitDir,directoryIdentity:directoryId(record.path),
    ...(artifact?{artifactIdentity:directoryId(artifact)}:{}),cleanup:'open' as const};
}

function pushEndpoint(repo:string,remote:string) {
  const urls = runGit(repo,['remote','get-url','--push','--all',remote],true).toString('utf8').trim().split(/\r?\n/);
  const url=urls[0];
  if (urls.length!==1 || !url || !(
    /^(?:https:\/\/[^\s/@]+\/|ssh:\/\/[^\s]+\/|[A-Za-z0-9_.-]+@[A-Za-z0-9.-]+:)/i.test(url)
    || drivePath.test(url) || (process.platform!=='win32' && url.startsWith('/'))
  )) throw new Error('WORKTREE_REMOTE_UNVERIFIED');
  return {url,endpointHash:createHash('sha256').update(url).digest('hex')};
}
export function verifyPublication(repo:string,request:z.infer<typeof publicationRequest>):Publication {
  gitText(repo,['check-ref-format',request.ref]);
  const {url,endpointHash}=pushEndpoint(repo,request.remote);
  let output:string;
  try {
    output=runGit(repo,['-c','protocol.allow=never','-c','protocol.https.allow=always','-c','protocol.ssh.allow=always',
      '-c','protocol.file.allow=always','ls-remote','--exit-code','--refs','--',url,request.ref],true).toString('utf8').trim();
  } catch {throw new Error('WORKTREE_PUBLICATION_NOT_VERIFIED');}
  const match=output.split('\t');
  const remoteTip=oid.parse(match[0]);
  if(match.length!==2 || match[1]!==request.ref)throw new Error('WORKTREE_PUBLICATION_NOT_VERIFIED');
  if(remoteTip!==request.commit)gitText(repo,['merge-base','--is-ancestor',request.commit,remoteTip]);
  return {...request,remoteTip,endpointHash,verifiedAt:new Date().toISOString()};
}
export function assertPublicationEndpoint(repo:string,proof:Publication) {
  if(pushEndpoint(repo,proof.remote).endpointHash!==proof.endpointHash)throw new Error('WORKTREE_REMOTE_CHANGED');
}
export function retainIntegration(repo:string,commit:string) {
  const ref=`refs/haes/published-worktrees/${oid.parse(commit)}`;
  // Git updates the local safety ref atomically. This is not a branch, and is never pushed here.
  safeGit(repo,['update-ref',ref,commit]);
}

function beneath(root:string,path:string) {
  const from=relative(pathKey(root),pathKey(path));
  return from==='' || (!isAbsolute(from) && from!=='..' && !from.startsWith('..'+(process.platform==='win32'?'\\':'/')));
}

/** Conservative local runtime evidence. A completed worktree lease and the OS probe are separate gates. */
export function observeWorktreeActivity(home:string,path:string,ownerId:string):Activity {
  if(!uuid.test(ownerId))return 'UNKNOWN';
  try {
    const runtime=new DatabaseSync(join(home,'state_5.sqlite'),{readOnly:true});
    try {
      const history=new DatabaseSync(join(home,'thread_history_1.sqlite'),{readOnly:true});
      try {
        const seen = new Set([ownerId]);
        const owner=runtime.prepare('SELECT id FROM threads WHERE id = ?').get(ownerId);
        if(!owner)return 'UNKNOWN';
        const rootPart=pathKey(path).replaceAll('\\','/');
        const candidates=runtime.prepare(`SELECT id,cwd FROM threads
          WHERE instr(lower(replace(cwd,char(92),'/')),?)>0 LIMIT 1001`).all(rootPart);
        if(candidates.length>1000)return 'UNKNOWN';
        for(const row of candidates)if(typeof row.cwd==='string' && typeof row.id==='string' && beneath(path,row.cwd))seen.add(row.id);
        const children=runtime.prepare('SELECT child_thread_id FROM thread_spawn_edges WHERE parent_thread_id=? LIMIT 101');
        for(const id of seen) {
          if(seen.size>100)return 'UNKNOWN';
          for(const child of children.all(id))if(typeof child.child_thread_id==='string')seen.add(child.child_thread_id);
        }
        const turns=history.prepare('SELECT status FROM thread_turns WHERE thread_id=? ORDER BY rollout_ordinal DESC LIMIT 1');
        const running=history.prepare(`SELECT 1 FROM thread_turns WHERE thread_id=? AND status='inProgress' LIMIT 1`);
        let unknown=false;
        for(const id of seen) {
          if(running.get(id))return 'ACTIVE';
          const latest=turns.get(id)?.status;
          if(!['completed','interrupted','failed'].includes(String(latest)))unknown=true;
        }
        return unknown?'UNKNOWN':'CLEAR';
      } finally {history.close();}
    } finally {runtime.close();}
  } catch {return 'UNKNOWN';}
}

export function checkOsOpenFiles(path:string,probePath:string|undefined):{activity:Activity;logicalBytes:number|null;allocatedBytes:number|null} {
  const unknown={activity:'UNKNOWN' as const,logicalBytes:null,allocatedBytes:null};
  if(!probePath || !existsSync(probePath))return unknown;
  try {
    const run=spawnSync('python',['-B',probePath,path],{encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true,timeout:30000,maxBuffer:128000});
    if(run.error || run.status===null)return unknown;
    const parsed=z.object({status:z.enum(['CLEAR','ACTIVE','UNKNOWN']),logical_bytes:z.number().int().nonnegative().optional(),
      allocated_bytes:z.number().int().nonnegative().optional(),allocated_bytes_complete:z.boolean().optional()}).passthrough().parse(JSON.parse(run.stdout));
    if(run.status!==({CLEAR:0,ACTIVE:1,UNKNOWN:2}[parsed.status]))return unknown;
    return {activity:parsed.status,logicalBytes:parsed.logical_bytes??null,
      allocatedBytes:parsed.allocated_bytes_complete?parsed.allocated_bytes??null:null};
  } catch {return unknown;}
}

/** Only the empty-at-allocation designated scratch area is eligible for artifact cleanup. */
export function removeScratchArea(root:string,path:string,identity:string) {
  directChild(root,path);
  if(missingPath(path))return;
  if(directoryId(path)!==identity)throw new Error('WORKTREE_ARTIFACT_IDENTITY_CHANGED');
  const files:string[]=[];
  const directories:string[]=[];
  const scan=(directory:string) => {
    if(!beneath(path,directory) || !samePath(realpathSync.native(directory),directory))throw new Error('WORKTREE_UNSAFE_ARTIFACT');
    for(const name of readdirSync(directory)) {
      if(name.toLowerCase()==='.git')throw new Error('WORKTREE_UNSAFE_ARTIFACT');
      const entry=join(directory,name);
      const stat=lstatSync(entry);
      if(stat.isSymbolicLink() || !beneath(path,entry) || files.length+directories.length>50000)throw new Error('WORKTREE_UNSAFE_ARTIFACT');
      if(stat.isDirectory())scan(entry);
      else if(stat.isFile() && stat.nlink===1)files.push(entry);
      else throw new Error('WORKTREE_UNSAFE_ARTIFACT');
    }
    directories.push(directory);
  };
  scan(path);
  for(const entry of files)unlinkSync(entry);
  for(const directory of directories)rmdirSync(directory);
}

export function eligiblePrune(repo:string,knownMissing:Array<{path:string;gitDir:string}>) {
  if(!knownMissing.length)return false;
  const worktrees=listGitWorktrees(repo,safeGit);
  const candidates=worktrees.filter(entry=>entry.prunable);
  if(!candidates.length || candidates.some(entry=>!knownMissing.some(known=>samePath(known.path,entry.path)) || !missingPath(entry.path)))return false;
  const preview=spawnSync('git',gitArgs(repo,['worktree','prune','--dry-run','--verbose','--expire','now']),
    {encoding:'utf8',windowsHide:true,env:gitEnvironment(),timeout:15000,maxBuffer:4096});
  if(preview.error || preview.status!==0)return false;
  const dryRun=(preview.stdout+'\n'+preview.stderr).trim();
  const admins=dryRun.split(/\r?\n/).map(line=>/^Removing worktrees\/([^:]+):/.exec(line)?.[1]);
  if(admins.length!==candidates.length || admins.some(admin=>!admin || !knownMissing.some(known=>basename(known.gitDir)===admin)))return false;
  const again=listGitWorktrees(repo,safeGit).filter(entry=>entry.prunable);
  if(JSON.stringify(again)!==JSON.stringify(candidates))return false;
  safeGit(repo,['worktree','prune','--expire','now']);
  return !listGitWorktrees(repo,safeGit).some(entry=>candidates.some(candidate=>samePath(entry.path,candidate.path)));
}
