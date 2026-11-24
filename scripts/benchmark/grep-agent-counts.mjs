import { GrepLineMatcher } from '../../src/harness/file-tools/grep/regex-matcher.ts';
import { FILE_SCAN_CONCURRENCY } from '../../src/harness/file-tools/grep/scan-budget.ts';
// 一项文件读到结尾才发布计数。范围和读取的不完整信息不折算成零。
export async function countScan(inv, plan, ctx) {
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
