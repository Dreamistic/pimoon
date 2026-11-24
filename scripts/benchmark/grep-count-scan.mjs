// 独立研究入口，使用真实 inventory、快照读取和行 matcher；不注册到产品。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url));
const parent = path.join(root, '.tmp/tests/grep-count-scan');
await fs.mkdir(parent, { recursive: true });
const dir = await fs.mkdtemp(path.join(parent, 'run-'));
for (const k of ['PIMOON_HOME','HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TMP','TEMP']) {
  process.env[k] = path.join(dir,k); await fs.mkdir(process.env[k]);
}
process.env.PI_FILE_TOOLS_CONFIG = path.join(dir,'config.jsonc');
await fs.writeFile(process.env.PI_FILE_TOOLS_CONFIG, '{}');
const work = path.join(dir,'work'); await fs.mkdir(work);
const base = '../../src/harness/file-tools/';
const { FileToolsHost } = await import(base+'runtime/host.ts');
const { buildScopeInventory } = await import(base+'grep/inventory.ts');
const { scanInventoryText } = await import(base+'grep/text-scanner.ts');
const { createQueryPlan } = await import(base+'grep/query-plan.ts');
const { GrepLineMatcher } = await import(base+'grep/regex-matcher.ts');
const { FILE_SCAN_CONCURRENCY } = await import(base+'grep/scan-budget.ts');
const host = new FileToolsHost();
const ctx = await host.open({cwd:work,sessionId:'count-research'});
assert.notEqual(ctx.status,'failed');
async function inventory(paths, maxSearchBytes=10000000) {
  const inv=await buildScopeInventory({paths},{...ctx,maxDepth:20,maxEntries:10000,maxSearchBytes});
  assert.notEqual(inv.status,'failed'); return inv;
}
// 一项文件读到结尾才发布计数。范围和读取的不完整信息不折算成零。
async function count(inv, plan) {
  const matcher = new GrepLineMatcher(plan.regex,plan.queryMode==='literal');
  const errors=inv.scopeErrors.map(e=>({path:e.path,code:e.error.code})), counts=new Map();
  async function scan(f) {
    const opened=await ctx.filesystem.content.scanLines(f.ref,{expectedSnapshot:f.snapshot});
    if(!opened.ok) return {error:opened.error.code};
    let n=0, pending=[], chars=0;
    async function flush(){const hits=await matcher.match(pending,ctx.operation.signal); for(const h of hits) if(h!==undefined) n++; pending=[]; chars=0;}
    try {for await(const line of opened.value){if(!line.ok)return {error:line.error.code}; pending.push(line.value.text); chars+=line.value.text.length; if(pending.length>=256||chars>=65536) await flush();}
      if(pending.length) await flush(); return {n};
    }finally{await opened.value.close();}
  }
  try {for(let i=0;i<inv.files.length;i+=FILE_SCAN_CONCURRENCY){const batch=inv.files.slice(i,i+FILE_SCAN_CONCURRENCY);
    const results=await Promise.allSettled(batch.map(scan));
    for(const [j,r] of results.entries()){if(r.status==='rejected') throw r.reason; const v=r.value; if(v.error) errors.push({path:batch[j].path,code:v.error}); else if(v.n) counts.set(batch[j].path,v.n);}
  }}finally{matcher.dispose();}
  return {counts:Object.fromEntries(counts),errors,reasons:inv.truncationReasons,skipped:inv.skipped,complete:!(errors.length||inv.truncationReasons.length||inv.incomplete.length||Object.values(inv.skipped).some(Boolean))};
}
const rows=[];
try {
  await fs.writeFile(path.join(work,'a.txt'),'needle needle\r\n'.repeat(10020)+'尾 needle');
  await fs.writeFile(path.join(work,'b.txt'),'needle\nother\nneedle');
  const all=await inventory(['a.txt','b.txt']);
  for(const [q,mode,truth] of [['needle','literal',{'a.txt':10021,'b.txt':2}],['尾','literal',{'a.txt':1}],['absent','literal',{}],['^needle','regex',{'a.txt':10020,'b.txt':2}]]){
    const plan=createQueryPlan({query:q,mode}); const row={q,A:[],B:[]};
    for(let i=0;i<5;i++)for(const arm of i%2?['B','A']:['A','B']){
      const start=performance.now();const out=arm==='A'?await scanInventoryText(all,plan,ctx):await count(all,plan); const ms=performance.now()-start;
      if(i) row[arm].push(+ms.toFixed(2));
      if(arm==='A'){assert.equal(out.totalHits,Object.values(truth).reduce((a,b)=>a+b,0));row.stored=out.hits.length;row.dropped=out.stats.droppedTextHits;}
      else {assert.equal(out.complete,true);assert.deepEqual(out.counts,truth);row.counts=out.counts;}
    }rows.push(row);
  }
  const plan=createQueryPlan({query:'needle',mode:'literal'});
  const missing=await count(await inventory(['b.txt','missing.txt']),plan);
  assert.deepEqual(missing.counts,{'b.txt':2}); assert.equal(missing.complete,false);assert.ok(missing.errors.length);
  const limitedInv=await inventory(['.'],32);const limited=await count(limitedInv,plan);assert.equal(limited.complete,false);assert.ok(limitedInv.truncationReasons.length||Object.keys(limitedInv.skipped).length);
  await fs.writeFile(path.join(work,'b.txt'),'changed'); const changed=await count(all,plan);assert.equal(changed.complete,false);assert.deepEqual(changed.counts,{'a.txt':10021});
  await fs.writeFile(path.join(work,'__proto__'),'needle needle');
  const special=await count(await inventory(['__proto__']),plan);assert.equal(special.complete,true);assert.equal(special.counts['__proto__'],1);
  console.log(JSON.stringify({rows,missing,limited,changed,special}));
} finally {ctx.dispose();host.dispose();}
