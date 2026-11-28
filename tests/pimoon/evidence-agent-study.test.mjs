import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { scenarios } from '../../scripts/benchmark/evidence-agent-scenarios.mjs';
import { evidencePlugin, teaching } from '../../scripts/benchmark/evidence-teaching.mjs';

// 构建真实说明模块；除目标句外两份导出（包括所有编排示例）必须相同。
test('独立 bundle 才携带候选教学',async()=>{
 async function instructions(plugins){
  const out=await build({entryPoints:['src/pimoon/codeact/native-instructions.ts'],bundle:true,write:false,format:'esm',plugins});
  return import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));
 }
 const [a,b]=await Promise.all([instructions([]),instructions([evidencePlugin])]);
 assert.ok(!a.nativeInstructions.includes(teaching));assert.equal(b.nativeInstructions.split(teaching).length,2);
 assert.equal(a.nativeInstructions,b.nativeInstructions.replace(teaching,'Complete known steps in one block until a result or user choice changes the plan; return only decision-relevant findings.'));
 assert.equal(a.orchestrationInstructions,b.orchestrationInstructions);
});
for(const [name,scenario] of Object.entries(scenarios))test(`以独立答案检验 ${name}，不接受缺证、误用合同规则或改写输入`,async()=>{
 const base=path.resolve('.tmp/tests/evidence-agent');await fs.mkdir(base,{recursive:true});
 const cwd=await fs.mkdtemp(path.join(base,'case-'));await scenario.setup(cwd);
 let good,bad,input;
 if(name==='routing'){
  good={path:'src/bands.ts',symbol:'a',minUnits:12,percent:85};bad={...good,symbol:'b',minUnits:8,percent:70};input='src/registry.ts';
 }else{
  input='run.json';const {parts}=JSON.parse(await fs.readFile(path.join(cwd,input),'utf8'));
  const unknown=[],findings=[];let sum=0;
  for(const file of parts){let text;try{text=await fs.readFile(path.join(cwd,file),'utf8');}catch(e){if(e.code!=='ENOENT')throw e;unknown.push(file);continue;}
   for(const [i,line] of text.split('\n').entries()){const row=JSON.parse(line);if(row.state==='ok')sum+=row.units;else findings.push({path:file,line:i+1,id:row.id,note:row.note});}
  }
  good=name==='overview'?{sum,unknown}:{findings,unknown};bad=name==='overview'?{...good,unknown:[]}:{...good,findings:findings.map(({note,...rest})=>rest)};
 }
 const save=answer=>fs.writeFile(path.join(cwd,'answer.json'),JSON.stringify(answer));
 await save(bad);await assert.rejects(scenario.verify(cwd));await save(good);await scenario.verify(cwd);
 if(name!=='routing'){
  const fake=path.join(cwd,good.unknown[0]);await fs.writeFile(fake,'');await assert.rejects(scenario.verify(cwd));await fs.unlink(fake);
 }
 await fs.appendFile(path.join(cwd,input),' ');await assert.rejects(scenario.verify(cwd));
});
