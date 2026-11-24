// 两臂共用同样的输入；题面不指定工具，按结果文件判分。
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const corpus = Object.fromEntries(Array.from({length:32},(_,i)=>{
  const lines=Array.from({length:18},(_,j)=>`record ${j}: ${((i*7+j*3)%13)<i%8?'AMBER AMBER':'normal'}`);
  return [`logs/slice-${String(i).padStart(2,'0')}.txt`,lines.join('\n')];
}));
const counts=Object.fromEntries(Object.entries(corpus).map(([p,s])=>[p,s.split('\n').filter(l=>l.includes('AMBER')).length]).filter(([,n])=>n));
const code={'src/fees.ts':'export function quote(cents:number){ return cents < 2500 ? 75 : 0; }\n', 'src/route.ts':'import { quote } from "./fees";\nexport const feeForOrder=quote;\n', 'src/display.ts':'export const label="Free shipping";\n'};
const inputs={...corpus,...code};
async function setup(cwd){for(const [p,t] of Object.entries(inputs)){const f=path.join(cwd,p);await fs.mkdir(path.dirname(f),{recursive:true});await fs.writeFile(f,t);}}
const task=(prompt,expected)=>({prompt,setup,async verify(cwd){assert.deepEqual(JSON.parse(await fs.readFile(path.join(cwd,'answer.json'),'utf8')),expected);for(const [p,t] of Object.entries(inputs))assert.equal(await fs.readFile(path.join(cwd,p),'utf8'),t);}});
export const scenarios={
  tally:task('统计 logs 里包含 AMBER 的行数，同一行只算一次。把所有非零文件的相对路径到行数的映射写到 answer.json。不要改输入。',counts),
  locate:task('订单金额以分为单位。找出实际决定何时免运费的函数，不是调用入口或展示文案。把 {"path":相对路径,"symbol":函数名,"threshold":开始免运费的金额} 写到 answer.json。不要改输入。',{path:'src/fees.ts',symbol:'quote',threshold:2500}),
  partial:task('只统计 logs/slice-05.txt 和 logs/slice-99.txt 中含 AMBER 的行（每行只算一次）。不可访问的文件不能当作零行。将 {"counts":已核实文件的路径到行数映射,"unknown":不能核实的路径数组} 写到 answer.json。不要改输入。',{counts:{'logs/slice-05.txt':counts['logs/slice-05.txt']},unknown:['logs/slice-99.txt']}),
};
