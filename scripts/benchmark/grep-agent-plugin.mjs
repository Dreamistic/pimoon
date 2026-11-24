// 只在研究 bundle 改变 schema 和适配器，不触及桌面源码。锚点改变时拒绝构建。
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const core = fileURLToPath(new URL('./grep-agent-counts.mjs',import.meta.url));
function sub(text,a,b){if(text.split(a).length!==2)throw new Error(`实验源码锚点不唯一: ${a}`);return text.replace(a,()=>b);}
export const grepAgentPlugin=(intent=false)=>({name:'study-grep-counts',setup(build){
  build.onLoad({filter:/file-tools[\\/]grep[\\/]schema\.ts$/},async x=>({loader:'ts',resolveDir:path.dirname(x.path),contents:sub(await fs.readFile(x.path,'utf8'),'query: Type.String',`output: Type.Optional(Type.Literal("counts", {description:"${intent ? "Only for exhaustive file lists or matching-line totals. Pass all requested paths together; check complete/errors. Omit output to locate implementations or inspect matching code." : "Per-file matching-line counts. Check complete and errors before treating counts as exhaustive. Omit for code regions."}"})),\n\t\tquery: Type.String`)}));
  build.onLoad({filter:/file-tools[\\/]pi[\\/]adapters[\\/]grep\.ts$/},async x=>({loader:'ts',resolveDir:path.dirname(x.path),contents:`import {countScan} from ${JSON.stringify(core)};\nimport {createQueryPlan} from '../../grep/query-plan.ts';\nimport {buildScopeInventory} from '../../grep/inventory.ts';\n`+sub(await fs.readFile(x.path,'utf8'),'const result = await tool.execute',`if(params.output==='counts'){
    const plan=createQueryPlan(params); if(isFailed(plan))return plan;
    const limits=opened.limits; const inv=await buildScopeInventory({paths:plan.paths,glob:plan.glob},{...opened,maxDepth:limits.grep_max_depth,maxEntries:limits.grep_max_entries,maxSearchBytes:limits.grep_max_search_bytes}); if(isFailed(inv))return inv;
    const v=await countScan(inv,plan,opened);return {content:[{type:'text',text:JSON.stringify(v)}],structuredContent:v};
  } const result = await tool.execute`)}));
  build.onLoad({filter:/file-tools[\\/]pi[\\/]search-output\.ts$/},async x=>({loader:'ts',resolveDir:path.dirname(x.path),contents:sub(await fs.readFile(x.path,'utf8'),'export const grepOutputSchema = Type.Object(',`export const grepOutputSchema = Type.Union([Type.Object({counts:Type.Record(Type.String(),Type.Integer()),complete:Type.Boolean(),errors:Type.Array(Type.Object({path:Type.String(),code:Type.String()})),reasons:Type.Array(Type.String()),skipped:Type.Object({})}), regionsSchema()]);\nfunction regionsSchema(){return Type.Object(`).replace('scope_errors: scopeErrors,\n});\n\n/**','scope_errors: scopeErrors,\n});}\n\n/**').replace('scope_errors: scopeErrors,\r\n});\r\n\r\n/**','scope_errors: scopeErrors,\r\n});}\r\n\r\n/**')}));
}});
