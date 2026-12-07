#!/usr/bin/env node
/** Deterministic, local-only graph over Markdown knowledge and its evidence. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSION = 1;
export const DEFAULT_INDEX = 'docs/INDEX.md';
const MAX_DOCS = 4000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const KINDS = new Set(['architecture','domain','decision','contract','operations','testing','convention','product','index']);
const STATUSES = new Set(['observed','verified','accepted','proposed','historical','hypothesis','unknown','superseded','deprecated','active']);

function inside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}
function normalizeRef(value) {
  return String(value).replaceAll('\\', '/').replace(/^\.\//, '');
}
function parseLinkTarget(raw) {
  const target = raw.trim().replace(/^<|>$/g, '').replace(/\\([()])/g, '$1');
  if (!target || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(target)) return null;
  const noFragment = target.split(/[?#]/, 1)[0];
  if (!noFragment) return null;
  try { return decodeURIComponent(noFragment); } catch { return noFragment; }
}
function linksIn(markdown) {
  const out = [], refs = new Map();
  // Ignore examples and inline code so they do not create false graph edges.
  const text = markdown.replace(/```[^\n]*\n[\s\S]*?\n```/g,'').replace(/~~~[^\n]*\n[\s\S]*?\n~~~/g,'').replace(/`+[^`\n]*`+/g,'');
  for (const m of text.matchAll(/^\s{0,3}\[([^\]]+)\]:\s*<?([^\s>]+)>?/gm)) refs.set(m[1].trim().toLowerCase(),m[2]);
  for (const m of text.matchAll(/!?(?:\[[^\]]*\])\[([^\]]*)\]/g)) {
    const key=(m[1]||m[0].match(/\[([^\]]*)\]/)?.[1]||'').trim().toLowerCase();
    if(refs.has(key)) { const target=parseLinkTarget(refs.get(key)); if(target!==null) out.push(target); }
  }
  for (const m of text.matchAll(/(?<!!)\[([^\]]+)\](?!\s*[\[(])/g)) {
    const key=m[1].trim().toLowerCase();
    if(refs.has(key)) { const target=parseLinkTarget(refs.get(key)); if(target!==null) out.push(target); }
  }
  // Inline links and images.
  for (const m of text.matchAll(/!?(?:\[[^\]]*\])\(\s*(<[^>]+>|[^\s)]+)(?:\s+[^)]*)?\)/g)) {
    const target = parseLinkTarget(m[1]);
    if (target !== null) out.push(target);
  }
  // Explicit HTML hrefs are common in maintained docs.
  for (const m of text.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi)) {
    const target = parseLinkTarget(m[1]);
    if (target !== null) out.push(target);
  }
  return [...new Set(out)];
}
function parseKnowledgeBlocks(markdown) {
  const blocks = [];
  for (const m of markdown.matchAll(/```haes-knowledge\s*\r?\n([\s\S]*?)\r?\n```/g)) {
    try { blocks.push(JSON.parse(m[1])); }
    catch (error) { blocks.push({ __parseError: error.message }); }
  }
  return blocks;
}

/** Build reachable Markdown graph from index. No writes/network/git calls are performed. */
export function buildGraph({ root = process.cwd(), index = DEFAULT_INDEX, onDocumentRead } = {}) {
  const realRoot = fs.realpathSync(root);
  const indexPath = path.resolve(realRoot, index);
  if (!inside(realRoot, indexPath)) throw new Error(`Index escapes repository root: ${index}`);
  const queue = [indexPath], seen = new Set(), docs = new Map(), edges = [], issues = [];
  let totalBytes=0;
  while (queue.length) {
    const file = queue.shift();
    let real;
    try { real = fs.realpathSync(file); }
    catch { issues.push({ code:'missing-link', path:normalizeRef(path.relative(realRoot,file)), from:null }); continue; }
    if (!inside(realRoot, real)) { issues.push({ code:'path-escape', path:normalizeRef(path.relative(realRoot,file)), from:null }); continue; }
    const rel = normalizeRef(path.relative(realRoot, real));
    if (seen.has(rel)) continue;
    if (seen.size >= MAX_DOCS) { issues.push({code:'document-limit', limit:MAX_DOCS}); break; }
    const stat = fs.statSync(real);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) { issues.push({code:'unreadable-document',path:rel,size:stat.size}); continue; }
    if(totalBytes+stat.size>MAX_TOTAL_BYTES) { issues.push({code:'total-byte-limit',limit:MAX_TOTAL_BYTES,path:rel}); break; }
    if (path.extname(real).toLowerCase() !== '.md') continue;
    seen.add(rel);
    const markdown = fs.readFileSync(real,'utf8');
    totalBytes+=stat.size;
    if(typeof onDocumentRead==='function') onDocumentRead(rel,stat.size);
    const links = linksIn(markdown);
    const blocks = parseKnowledgeBlocks(markdown);
    docs.set(rel,{path:rel,title:markdown.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? path.basename(rel,'.md'),links,blocks});
    for (const link of links) {
      const target = path.resolve(path.dirname(real), link);
      if (!inside(realRoot,target)) { issues.push({code:'path-escape',path:normalizeRef(path.relative(realRoot,target)),from:rel}); continue; }
      let targetReal;
      try { targetReal = fs.realpathSync(target); }
      catch { issues.push({code:'missing-link',path:normalizeRef(path.relative(realRoot,target)),from:rel}); continue; }
      if (!inside(realRoot,targetReal)) { issues.push({code:'path-escape',path:normalizeRef(path.relative(realRoot,target)),from:rel}); continue; }
      edges.push({from:rel,to:normalizeRef(path.relative(realRoot,targetReal)),type:'links'});
      if (path.extname(targetReal).toLowerCase() === '.md') queue.push(targetReal);
    }
  }
  const entities = [], idMap = new Map();
  for (const doc of docs.values()) {
    for (const block of doc.blocks) {
      if (block?.__parseError) { issues.push({code:'invalid-metadata-json',path:doc.path,error:block.__parseError}); continue; }
      if (!block || typeof block !== 'object' || Array.isArray(block)) { issues.push({code:'invalid-metadata',path:doc.path}); continue; }
      const entity = {...block, document:doc.path};
      if (typeof entity.id !== 'string' || !entity.id.trim()) issues.push({code:'missing-id',path:doc.path});
      else {
        if (idMap.has(entity.id)) issues.push({code:'duplicate-id',id:entity.id,paths:[idMap.get(entity.id).document,doc.path]});
        else idMap.set(entity.id,entity);
      }
      entities.push(entity);
    }
  }
  for (const entity of entities) {
    if (entity.kind && !KINDS.has(entity.kind)) issues.push({code:'invalid-kind',id:entity.id,kind:entity.kind});
    if (entity.status && !STATUSES.has(entity.status)) issues.push({code:'invalid-status',id:entity.id,status:entity.status});
    if(entity.domains!==undefined && (!Array.isArray(entity.domains)||entity.domains.some(d=>typeof d!=='string'))) issues.push({code:'invalid-domains',id:entity.id});
    for (const field of ['sources','tests','relationships']) if(entity[field]!==undefined&&!Array.isArray(entity[field])) issues.push({code:'invalid-array-field',id:entity.id,field});
    for (const field of ['sources','tests']) for (const ref of (Array.isArray(entity[field])?entity[field]:[])) {
      if (!ref || typeof ref.path !== 'string') { issues.push({code:'invalid-evidence-ref',id:entity.id,field}); continue; }
      const absolute=path.resolve(realRoot,ref.path);
      if (!inside(realRoot,absolute)) { issues.push({code:'path-escape',id:entity.id,path:ref.path}); continue; }
      try { const real=fs.realpathSync(absolute); if (!inside(realRoot,real)) throw new Error('outside root'); if(!fs.statSync(real).isFile()) issues.push({code:'evidence-not-file',id:entity.id,field,path:ref.path}); }
      catch { issues.push({code:'missing-evidence',id:entity.id,field,path:ref.path}); }
    }
    for (const rel of (Array.isArray(entity.relationships)?entity.relationships:[])) {
      if (!rel || typeof rel.target !== 'string') { issues.push({code:'invalid-relationship',id:entity.id}); continue; }
      if (!idMap.has(rel.target)) issues.push({code:'missing-relationship-target',id:entity.id,target:rel.target});
      edges.push({from:entity.id,to:rel.target,type:rel.type ?? 'related'});
      if (rel.type === 'supersedes') {
        const target=idMap.get(rel.target);
        if (!target || (target.kind!=='decision' && target.kind!=='architecture')) issues.push({code:'invalid-supersession-target',id:entity.id,target:rel.target});
        if (entity.kind!=='decision' && entity.kind!=='architecture') issues.push({code:'invalid-supersession-source',id:entity.id});
        if(target && target.status!=='superseded') issues.push({code:'conflicting-supersession-status',id:entity.id,target:rel.target,targetStatus:target.status??null});
      }
    }
  }
  return {version:VERSION,root:realRoot,index:normalizeRef(path.relative(realRoot,indexPath)),documents:[...docs.values()],entities,edges,issues};
}

export function validateGraph(graph) { return [...graph.issues]; }
export function find(graph, text) {
  const q=String(text).toLocaleLowerCase();
  return [...graph.entities.filter(e=>JSON.stringify(e).toLocaleLowerCase().includes(q)),...graph.documents.filter(d=>`${d.path} ${d.title}`.toLocaleLowerCase().includes(q))];
}
export function byDomain(graph, domain) { return graph.entities.filter(e=>Array.isArray(e.domains)&&e.domains.includes(domain)); }
export function getNode(graph,id) { return graph.entities.find(e=>e.id===id) ?? graph.documents.find(d=>d.path===normalizeRef(id)) ?? null; }
export function related(graph,id) {
  const key=getNode(graph,id)?.id ?? normalizeRef(id);
  const ids=new Set(graph.edges.filter(e=>e.from===key||e.to===key).map(e=>e.from===key?e.to:e.from));
  return [...ids].map(x=>getNode(graph,x) ?? x);
}
/** Return knowledge entities whose evidence refers to changed repository paths. */
export function impact(graph, paths) {
  const changed=new Set(paths.map(normalizeRef));
  const impacted=new Set();
  for(const doc of graph.documents) if(changed.has(doc.path)) {
    impacted.add(doc.path);
    for(const entity of graph.entities) if(entity.document===doc.path) impacted.add(entity.id);
  }
  for(const entity of graph.entities) if(['sources','tests'].some(field=>(Array.isArray(entity[field])?entity[field]:[]).some(r=>r&&typeof r.path==='string'&&changed.has(normalizeRef(r.path))))) impacted.add(entity.id);
  // Include directly linked decisions so a changed source or knowledge document
  // surfaces the decisions that define its immediate context.
  for(const edge of graph.edges) if(impacted.has(edge.from)||impacted.has(edge.to)) {
    const neighbor=getNode(graph,impacted.has(edge.from)?edge.to:edge.from);
    if(neighbor && neighbor.kind==='decision') impacted.add(neighbor.id);
  }
  return [...impacted].map(id=>getNode(graph,id)).filter(Boolean);
}
export function exportGraph(graph) {
  return {version:graph.version,index:graph.index,documents:graph.documents,entities:graph.entities,edges:graph.edges,issues:graph.issues};
}

function usage() {
  return `Usage: node knowledge-graph.mjs <find|domain|node|related|impact|validate|export> [value] [--root PATH] [--index PATH]\n\nCommands:\n  find TEXT          Search documents and knowledge blocks\n  domain NAME        List blocks tagged with domain\n  node ID|PATH       Show one block or Markdown document\n  related ID|PATH    Show direct graph neighbors\n  impact PATH...     Find entries backed by changed source/test paths\n  validate           Report graph validation issues (exit 1 when invalid)\n  export             Emit deterministic JSON graph\n\nIndex defaults to ${DEFAULT_INDEX}; all paths are repository-relative.`;
}
function cli(argv) {
  const positional=[]; let root=process.cwd(),index=DEFAULT_INDEX;
  for(let i=0;i<argv.length;i++) {
    if(argv[i]==='--root') root=argv[++i]; else if(argv[i]==='--index') index=argv[++i]; else positional.push(argv[i]);
  }
  const [command,...args]=positional;
  if(!command||command==='--help'||command==='help') { process.stdout.write(`${usage()}\n`); return 0; }
  const graph=buildGraph({root,index}); let result;
  if(command==='find') result=find(graph,args.join(' '));
  else if(command==='domain') result=byDomain(graph,args[0]??'');
  else if(command==='node') result=getNode(graph,args[0]??'');
  else if(command==='related') result=related(graph,args[0]??'');
  else if(command==='impact') result=impact(graph,args);
  else if(command==='validate') { result=validateGraph(graph); process.stdout.write(`${JSON.stringify({valid:result.length===0,issues:result},null,2)}\n`); return result.length?1:0; }
  else if(command==='export') result=exportGraph(graph);
  else throw new Error(`Unknown command: ${command}\n${usage()}`);
  process.stdout.write(`${JSON.stringify(result,null,2)}\n`); return result===null?1:0;
}
if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try { process.exitCode=cli(process.argv.slice(2)); }
  catch(error) { process.stderr.write(`${error.message}\n`); process.exitCode=2; }
}
