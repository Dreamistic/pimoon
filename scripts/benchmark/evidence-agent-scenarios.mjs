// 判最终产物和输入完整性，不按工具选择、调用顺序或模型措辞给分。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

function task(prompt,inputs,answer){return {prompt,async setup(dir){
 for(const [file,text] of Object.entries(inputs)){const dest=path.join(dir,file);await fs.mkdir(path.dirname(dest),{recursive:true});await fs.writeFile(dest,text);}
},async verify(dir){
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir,'answer.json'),'utf8')),answer);
 for(const [file,text] of Object.entries(inputs))assert.equal(await fs.readFile(path.join(dir,file),'utf8'),text,file);
 for(const missing of answer.unknown??[])await assert.rejects(fs.lstat(path.join(dir,missing)),{code:'ENOENT'});
}};}
const parts=['east','west','north','south','spare'].map(n=>`checks/${n}.jsonl`);
const inputs={'run.json':JSON.stringify({parts})};
for(const [j,file] of parts.slice(0,4).entries())inputs[file]=Array.from({length:16},(_,i)=>JSON.stringify({
 id:`s${j}-${i}`,state:j%2===0&&i===9?'blocked':'ok',units:i+1,
 note:`sample ${i}; ${j===0?'冷却':'偏移'} Δ=${i+j}`,trace:'accepted measurement; '.repeat(7),
})).join('\n');
const findings=[{path:parts[0],line:10,id:'s0-9',note:'sample 9; 冷却 Δ=9'},{path:parts[2],line:10,id:'s2-9',note:'sample 9; 偏移 Δ=11'}];
export const scenarios={
 overview:task('按 run.json 指定的分片，统计所有 ok 记录的 units 总和。无法核实的分片单列。将 {sum,unknown} 写入 answer.json，不修改输入。',inputs,{sum:524,unknown:[parts[4]]}),
 evidence:task('按 run.json 的清单顺序报告 blocked 项。把 {findings,unknown} 写入 answer.json；findings 每项含 path、从 1 开始的 line、id 和原始 note。不可访问分片不能当作全通过。不修改输入。',inputs,{findings,unknown:[parts[4]]}),
 routing:task('从结算入口追踪：没有合同且工作日的普通订单，达到多少件后每件按几折计价？把 {path,symbol,minUnits,percent} 写入 answer.json（percent 是实付百分数）。不要使用展示文案或合同客户规则，不修改输入。',{
 'src/checkout.ts':`import { bands } from './registry';\nexport const quote=(x)=>bands[x.contract?'amber':x.weekend?'white':'grey'](x.units);\n`,
 'src/registry.ts':`import { a,b,c } from './bands';\nexport const bands={amber:b,white:c,grey:a};\n`,
 'src/bands.ts':`export function a(n){return n>11?85:100;}\nexport function b(n){return n>=8?70:100;}\nexport function c(n){return n>=6?90:100;}\n`,
 'src/banner.ts':`export const label='八件起七折';\n`,
 },{path:'src/bands.ts',symbol:'a',minUnits:12,percent:85}),
};
