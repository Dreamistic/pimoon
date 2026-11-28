// 仅读取已完成的合成任务；不执行历史模型代码、不修改或导出原始会话。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { countTokens } from 'gpt-tokenizer/encoding/o200k_base';
import { scenarios } from './grep-agent-scenarios.mjs';

const hash=createHash('sha256').update(await fs.readFile(new URL('./grep-agent-scenarios.mjs',import.meta.url))).digest('hex');
const directory=fileURLToPath(new URL('../../.tmp/tests/live-tools/',import.meta.url));
const json=async file=>JSON.parse(await fs.readFile(file,'utf8'));
async function optional(file){try{return await json(file);}catch(e){if(e.code==='ENOENT')return;throw e;}}
const tokens=text=>countTokens(text,{disallowedSpecial:new Set()});
const rows=[];let manifestsWithoutResults=0;
for(const d of await fs.readdir(directory,{withFileTypes:true})){
 if(!d.isDirectory()||!d.name.startsWith('run-'))continue;
 const root=path.join(directory,d.name), m=await optional(path.join(root,'manifest.json'));
 if(m?.scenarioModule!=='./benchmark/grep-agent-scenarios.mjs'||m.model!=='gpt-6.2-sol')continue;
 assert.equal(m.sources.pimoon['scripts/benchmark/grep-agent-scenarios.mjs'],hash,'语料版本不符');
 const results=await optional(path.join(root,'results.json'));
 if(!results){manifestsWithoutResults++;continue;}
 for(const x of results){
  assert.equal(x.app,'pimoon');assert.ok(Object.hasOwn(scenarios,x.scenario));
  assert.equal(x.ok,true,'本次冻结的 18 场原始运行均应成功；新增或失败运行需重新审阅');
  const home=path.join(root,`${x.round-1}-${x.scenario}-${x.app}`);
  await scenarios[x.scenario].verify(path.join(home,'workspace'));
  const tr=await json(path.join(home,'transcript.json'));
  const answer=await json(path.join(home,'workspace','answer.json'));
  const summary=x.scenario==='tally'?`counts complete; ${Object.keys(answer).length} files, ${Object.values(answer).reduce((a,b)=>a+b,0)} matching lines`:undefined;
  const groups=[];let children=[];
  for(const t of tr.toolResults){
   if(t.name!=='execute'){children.push(t.name);continue;}
   const text=t.result.content.filter(c=>c.type==='text').map(c=>c.text).join('\n');
   groups.push({text,children});children=[];
  }
  assert.equal(children.length,0);assert.equal(groups.length+1,x.requests);
  const rootTokens=groups.reduce((n,g)=>n+tokens(g.text),0);
  assert.equal(rootTokens,x.returnedToolTextTokens);
  const arm=m.grepIntent?'C':m.grepCounts?'B':'A';
  // 仅替换这份合成语料已成功且完整的 counts 字典行。异常、缺失、摘要和写入回执不移除。
  let changed=0;
  const hypotheticalTokens=groups.reduce((sum,g)=>sum+tokens(g.text.split('\n').map(l=>{
   if(x.scenario!=='tally'||!g.children.includes('grep')||!l.startsWith("{'counts': {")||!l.endsWith("'errors': [], 'reasons': [], 'skipped': {}, 'complete': True}"))return l;
   changed++;return summary;
  }).join('\n')),0);
  if(x.scenario==='tally')assert.equal(changed,arm==='A'?0:1);
  rows.push({task:x.scenario,arm,effort:x.thinkingLevel,requests:x.requests,blocks:groups.length,
   reads:groups.flatMap(g=>g.children).filter(n=>n==='read').length,rootTokens,wallMs:x.elapsedMs,
   ...(changed?{hypotheticalTokens}:{}),readThenWrite:groups.at(-1)?.children.join(',')==='write'&&groups.at(-2)?.children.includes('read')===true});
 }
}
rows.sort((a,b)=>a.task.localeCompare(b.task)||a.arm.localeCompare(b.arm)||a.effort.localeCompare(b.effort));
assert.equal(rows.length,18);assert.equal(new Set(rows.map(r=>[r.task,r.arm,r.effort].join('/'))).size,18);
console.log(JSON.stringify({fixtureSha256:hash,manifestsWithoutResults,rows},null,2));
