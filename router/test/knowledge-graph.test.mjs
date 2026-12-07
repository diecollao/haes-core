import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {buildGraph,byDomain,find,getNode,impact,related,validateGraph} from '../scripts/knowledge-graph.mjs';

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'haes-kg-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'docs'),{recursive:true});
  fs.mkdirSync(path.join(root,'src'),{recursive:true});
  fs.mkdirSync(path.join(root,'test'),{recursive:true});
  fs.writeFileSync(path.join(root,'src','a.js'),'export const a=1');
  fs.writeFileSync(path.join(root,'test','a.test.js'),'');
  return root;
}
const block=(obj)=>`\n\`\`\`haes-knowledge\n${JSON.stringify(obj,null,2)}\n\`\`\`\n`;
const ent=(id,extra={})=>({id,title:id,kind:'architecture',status:'verified',domains:['routing'],sources:[{path:'src/a.js'}],tests:[{path:'test/a.test.js'}],relationships:[],...extra});

test('walks only index-reachable Markdown and serves query operations deterministically',t=>{
  const root=fixture(t);
  fs.writeFileSync(path.join(root,'docs','INDEX.md'),`# Index\n\n[Architecture](architecture.md)\n`);
  fs.writeFileSync(path.join(root,'docs','architecture.md'),`# Routing\n${block(ent('arch.routing'))}`);
  fs.writeFileSync(path.join(root,'docs','orphan.md'),`# Orphan\n${block(ent('orphan'))}`);
  const g=buildGraph({root});
  assert.deepEqual(g.documents.map(d=>d.path),['docs/INDEX.md','docs/architecture.md']);
  assert.deepEqual(validateGraph(g),[]);
  assert.equal(byDomain(g,'routing')[0].id,'arch.routing');
  assert.equal(find(g,'Routing')[0].id,'arch.routing');
  assert.equal(getNode(g,'arch.routing').document,'docs/architecture.md');
  assert.equal(related(g,'docs/INDEX.md')[0].path,'docs/architecture.md');
  assert.equal(impact(g,['src/a.js'])[0].id,'arch.routing');
});

test('reports broken links, duplicate IDs, missing evidence and missing relationships',t=>{
  const root=fixture(t);
  fs.writeFileSync(path.join(root,'docs','INDEX.md'),`# Index\n[Missing](gone.md)\n[Known](known.md)\n`);
  fs.writeFileSync(path.join(root,'docs','known.md'),block(ent('same',{sources:[{path:'src/absent.js'}],relationships:[{type:'depends-on',target:'absent'}]}))+block(ent('same')));
  const issues=validateGraph(buildGraph({root}));
  for(const code of ['missing-link','duplicate-id','missing-evidence','missing-relationship-target']) assert.ok(issues.some(i=>i.code===code),code);
});

test('rejects repository escapes from links and evidence',t=>{
  const root=fixture(t), outside=path.join(path.dirname(root),'outside.md');
  try {
    fs.writeFileSync(outside,'# outside');
    fs.writeFileSync(path.join(root,'docs','INDEX.md'),`# Index\n[Out](../../outside.md)\n${block(ent('escape',{sources:[{path:'../../outside.md'}]}))}`);
    const issues=validateGraph(buildGraph({root}));
    assert.ok(issues.some(i=>i.code==='path-escape'));
  } finally { fs.rmSync(outside,{force:true}); }
});

test('validates typed links and supersession declarations',t=>{
  const root=fixture(t);
  fs.writeFileSync(path.join(root,'docs','INDEX.md'),`# Index\n${block(ent('decision.a',{kind:'decision',relationships:[{type:'supersedes',target:'domain.b'}]}))}${block(ent('domain.b',{kind:'domain'}))}`);
  assert.ok(validateGraph(buildGraph({root})).some(i=>i.code==='invalid-supersession-target'));
});

test('ignores Markdown examples in code and follows reference-style links while observing reads',t=>{
  const root=fixture(t), reads=[];
  fs.writeFileSync(path.join(root,'docs','INDEX.md'),`# Index\n\n[Architecture][adr]\n\n\`\`\`md\n[Fake](missing.md)\n\`\`\`\n\n[adr]: architecture.md\n`);
  fs.writeFileSync(path.join(root,'docs','architecture.md'),'# Architecture\n');
  const graph=buildGraph({root,onDocumentRead:(doc,bytes)=>reads.push({doc,bytes})});
  assert.deepEqual(graph.documents.map(d=>d.path),['docs/INDEX.md','docs/architecture.md']);
  assert.equal(graph.issues.some(i=>i.code==='missing-link'),false);
  assert.equal(reads.length,2);
  assert.ok(reads.every(r=>r.bytes>0));
});

test('handles malformed optional fields, rejects directory evidence, and includes changed docs plus related decisions in impact',t=>{
  const root=fixture(t);
  fs.mkdirSync(path.join(root,'src','folder'));
  fs.writeFileSync(path.join(root,'docs','INDEX.md'),`# Index\n[Policy](policy.md)\n`);
  fs.writeFileSync(path.join(root,'docs','policy.md'),block(ent('decision.policy',{kind:'decision',domains:'bad',sources:[{path:'src/folder'}]}))+block(ent('decision.root',{kind:'decision'}))+block(ent('domain.related',{kind:'domain',relationships:[{type:'constrained_by',target:'decision.root'}]}))+block(ent('malformed',{relationships:{bad:true}})));
  const graph=buildGraph({root});
  const codes=validateGraph(graph).map(i=>i.code);
  assert.ok(codes.includes('invalid-domains'));
  assert.ok(codes.includes('evidence-not-file'));
  assert.ok(codes.includes('invalid-array-field'));
  const impacted=impact(graph,['docs/policy.md']);
  assert.ok(impacted.some(n=>n.id==='decision.policy'));
  const codeImpact=impact(graph,['src/a.js']);
  assert.ok(codeImpact.some(n=>n.id==='decision.root'));
});

test('CLI validate returns nonzero for invalid graph and help documents commands',t=>{
  const root=fixture(t);
  fs.writeFileSync(path.join(root,'docs','INDEX.md'),'# Index\n[Broken](absent.md)\n');
  const script=fileURLToPath(new URL('../scripts/knowledge-graph.mjs',import.meta.url));
  const bad=spawnSync(process.execPath,[script,'validate','--root',root],{encoding:'utf8'});
  assert.equal(bad.status,1);
  assert.match(bad.stdout,/missing-link/);
  const help=spawnSync(process.execPath,[script,'--help'],{encoding:'utf8'});
  assert.equal(help.status,0);
  assert.match(help.stdout,/impact PATH/);
});
