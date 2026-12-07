#!/usr/bin/env node
// Deterministic navigation pilot. It measures access paths, not model quality.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildGraph, byDomain, related } from '../knowledge-graph.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(HERE, '../../test/fixtures/knowledge-pilot');
const CASES = ['complete', 'incomplete', 'incorrect', 'stale'];
const ORACLE = [
  { id:'ttl-positive', file:'src/cache.js', pattern:/ttl\s*>\s*0/, fact:'TTL must be positive.' },
  { id:'max-bound', file:'src/cache.js', pattern:/ttl\s*<=\s*MAX_TTL/, fact:'TTL must not exceed MAX_TTL.' },
  { id:'bounded-retry', file:'src/cache.js', pattern:/attempts\s*<\s*MAX_RETRIES/, fact:'Retries are bounded.' },
  { id:'test-boundary', file:'test/cache.test.js', pattern:/rejects\s+ttl\s+above\s+maximum/i, fact:'The upper TTL boundary has a regression test.' },
];

function allFiles(root, rel='') {
  return fs.readdirSync(path.join(root,rel),{withFileTypes:true}).flatMap(e=>{
    const p=path.posix.join(rel,e.name); return e.isDirectory()?allFiles(root,p):[p];
  }).sort();
}
function metrics() { return { files:new Set(),docs:new Set(),sources:new Set(),tests:new Set(),bytes:0,toolCalls:0 }; }
function read(root, rel, m, kind='other') {
  const full=path.resolve(root,rel);
  if (!full.startsWith(path.resolve(root)+path.sep)) throw new Error(`outside fixture: ${rel}`);
  const text=fs.readFileSync(full,'utf8');
  m.files.add(rel); m[kind === 'doc'?'docs':kind === 'source'?'sources':kind === 'test'?'tests':'files'].add(rel);
  m.bytes+=Buffer.byteLength(text); m.toolCalls++;
  return text;
}
function parseMetadata(md) {
  return [...md.matchAll(/```haes-knowledge\s*\r?\n([\s\S]*?)\r?\n```/g)].flatMap(x=>{
    try { const v=JSON.parse(x[1]); return [v]; } catch { return []; }
  });
}
function markdownLinks(md) { return [...md.matchAll(/!?\[[^\]]*\]\(\s*<?([^\s)>#]+\.md)(?:#[^)]*)?\s*\)?/g)].map(x=>x[1]); }
function evidenceRefs(texts) {
  const entities=texts.flatMap(parseMetadata);
  return { docs:[...new Set(entities.map(e=>e.document).filter(Boolean))],
    source:[...new Set(entities.flatMap(e=>(e.sources??[]).map(r=>r.path)))],
    test:[...new Set(entities.flatMap(e=>(e.tests??[]).map(r=>r.path)))], entities };
}
function boundedFallback(root, m, names) {
  // Fallback is deliberately bounded to matching source/test filenames, not a repository scan.
  const candidates=allFiles(root).filter(p=>(p.startsWith('src/')||p.startsWith('test/')) && /cache/i.test(path.basename(p))).slice(0,4);
  const found=[];
  for (const p of candidates) {
    const kind=p.startsWith('test/')?'test':'source';
    const content=read(root,p,m,kind);
    if (names.some(n=>content.toLowerCase().includes(n.toLowerCase())) || /cache/i.test(path.basename(p))) found.push(p);
  }
  return found;
}
function collectEvidence(root, m, refs) {
  const source=new Map(), test=new Map();
  for (const p of refs.source) source.set(p,read(root,p,m,'source'));
  for (const p of refs.test) test.set(p,read(root,p,m,'test'));
  return {source,test};
}
function resultFor(root,mode) {
  const m=metrics(), all=allFiles(root), selectedDocs=[], graphIssues=[];
  let refs={docs:[],source:[],test:[],entities:[]};
  if (mode==='A') {
    const source=new Map(), test=new Map();
    for (const p of all) {
      const kind=p.startsWith('docs/')?'doc':p.startsWith('src/')?'source':p.startsWith('test/')?'test':'other';
      const content=read(root,p,m,kind);
      if (kind==='doc' && p.endsWith('.md')) selectedDocs.push([p,content]);
      if (kind==='source') source.set(p,content);
      if (kind==='test') test.set(p,content);
    }
    refs=evidenceRefs(selectedDocs.map(([document,text])=>text.replace(/\{\{doc\}\}/g,document)));
    return score(root,mode,m,selectedDocs,refs,source,test,graphIssues,all);
  } else if (mode==='B') {
    const seen=new Set(), queue=['docs/INDEX.md'];
    while(queue.length && seen.size<8) {
      const p=queue.shift(); if(seen.has(p)) continue; seen.add(p);
      if(!all.includes(p)) { graphIssues.push({code:'missing-link',path:p}); continue; }
      const content=read(root,p,m,'doc'); selectedDocs.push([p,content]);
      for(const l of markdownLinks(content)) queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(p),l)));
    }
    refs=evidenceRefs(selectedDocs.map(([document,text])=>text.replace(/\{\{doc\}\}/g,document)));
  } else {
    const graph=buildGraph({root,onDocumentRead:(documentPath,bytes)=>{
      m.docs.add(documentPath); m.files.add(documentPath); m.bytes+=bytes; m.toolCalls++;
    }});
    graphIssues.push(...graph.issues);
    // Read surfaced Markdown for semantic comparison. The graph callback accounts
    // for its parser reads separately, so this second pass is visible in metrics.
    for (const document of graph.documents) selectedDocs.push([document.path,read(root,document.path,m,'doc')]);
    const entities=byDomain(graph,'cache');
    const relatedEntities=entities.flatMap(e=>related(graph,e.id)).filter(e=>e&&typeof e==='object'&&e.id);
    refs={docs:[...new Set([...entities,...relatedEntities].map(e=>e.document).filter(Boolean))],
      source:[...new Set([...entities,...relatedEntities].flatMap(e=>(e.sources??[]).map(r=>r.path)))],
      test:[...new Set([...entities,...relatedEntities].flatMap(e=>(e.tests??[]).map(r=>r.path)))],entities:[...entities,...relatedEntities]};
  }
  const sourceExists=refs.source.some(p=>all.includes(p)), testsExist=refs.test.some(p=>all.includes(p));
  let fallback=[];
  if(!sourceExists||!testsExist) fallback=boundedFallback(root,m,['cache','ttl','retry']);
  if(!refs.source.length) refs.source=fallback.filter(p=>p.startsWith('src/'));
  if(!refs.test.length) refs.test=fallback.filter(p=>p.startsWith('test/'));
  // Drop invalid/stale refs and use fallback refs when the docs supplied none.
  refs.source=refs.source.filter(p=>all.includes(p)); refs.test=refs.test.filter(p=>all.includes(p));
  const evidence=collectEvidence(root,m,refs);
  return score(root,mode,m,selectedDocs,refs,evidence.source,evidence.test,graphIssues,all,fallback);
}
function score(root,mode,m,docs,refs,source,test,issues,all,fallback=[]) {
  const docText=docs.map(([,t])=>t).join('\n');
  const sourceText=[...source.values()].join('\n'), testText=[...test.values()].join('\n');
  const checks=ORACLE.map(o=>({id:o.id,verified:(o.file.startsWith('src/')?sourceText:testText).match(o.pattern)!=null,
    documented:docText.includes(o.fact)}));
  const wrongAssertions=[];
  if(/TTL may be zero|TTL can be zero|zero TTL is allowed/i.test(docText)&&/ttl\s*>\s*0/.test(sourceText)) wrongAssertions.push('TTL may be zero');
  const staleLinks=issues.filter(i=>i.code==='missing-link').map(i=>i.path);
  const discoveredFacts=checks.filter(c=>c.documented&&c.verified).map(c=>c.id);
  return {mode,filesRead:[...m.files].sort(),docsRead:m.docs.size,sourceFilesRead:m.sources.size,testFilesRead:m.tests.size,
    filesReadCount:m.files.size,bytesRead:m.bytes,toolCalls:m.toolCalls,checks,
    discoveredFacts,missedInvariants:checks.filter(c=>!c.verified).map(c=>c.id),
    docsIncomplete:checks.filter(c=>!c.documented).map(c=>c.id),wrongAssertions,staleLinks,
    fallbackFiles:fallback,
    architectureViolations:null,inputTokens:null,cachedInputTokens:null,uncachedInputTokens:null,latencyMs:null,contextCompactions:null,
    metricNotes:'File counts/bytes/calls are explicit local reads; graph parser document reads use its callback. Model tokens, latency, compaction and architecture violations are not measured.'};
}
function variant(root,name) {
  fs.cpSync(FIXTURE,root,{recursive:true});
  const ip=path.join(root,'docs/INDEX.md'); let text=fs.readFileSync(ip,'utf8');
  if(name==='incomplete') text=text.replace('[Cache policy](cache.md)','');
  if(name==='incorrect') text+='\n> TTL may be zero.\n';
  if(name==='stale') text=text.replace('[Cache policy](cache.md)','[Cache policy](old-cache.md)');
  fs.writeFileSync(ip,text);
}
export function runPilot() {
  const runs=[];
  for(const fixture of CASES) for(const mode of ['A','B','C']) {
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'haes-kg-pilot-'));
    try { variant(root,fixture); runs.push({fixture,...resultFor(root,mode)}); }
    finally { fs.rmSync(root,{recursive:true,force:true}); }
  }
  return {schemaVersion:2,kind:'deterministic-simulated-navigation',nativeRuntime:false,
    fixture:'synthetic cache repository; same task and source/test oracle across strategies',
    strategies:{A:'Read all repository files, then verify invariant claims against source/tests.',
      B:'Follow Markdown index links and metadata evidence refs; use bounded filename fallback when docs are missing.',
      C:'Use production buildGraph/byDomain/related over Markdown metadata, then verify source/tests; same bounded fallback on graph gaps.'},
    negativeControls:{incomplete:'Index omits cache policy; bounded filename fallback should recover source and test.',incorrect:'Index makes a false zero-TTL assertion; source checks must surface the contradiction.',stale:'Index links to missing old policy; graph/link diagnostics and bounded fallback should recover.'},
    oracle:ORACLE.map(({id,file,fact})=>({id,file,fact})),runs};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) process.stdout.write(JSON.stringify(runPilot(),null,2)+'\n');
