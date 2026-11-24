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
const host = new FileToolsHost();
const ctx = await host.open({cwd:work,sessionId:'count-research'});
assert.notEqual(ctx.status,'failed');
async function inventory(paths, maxSearchBytes=10000000) {
  const inv=await buildScopeInventory({paths},{...ctx,maxDepth:20,maxEntries:10000,maxSearchBytes});
  assert.notEqual(inv.status,'failed'); return inv;
}
const { countScan } = await import("./grep-agent-counts.mjs");
const count = (inv, plan) => countScan(inv, plan, ctx);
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
