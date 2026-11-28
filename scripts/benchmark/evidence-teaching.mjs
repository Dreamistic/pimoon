import fs from 'node:fs/promises';
import path from 'node:path';

// 只替换研究 bundle 内的一句说明，不修改生产声明、不提供答案或指定搜索工具。
const current='Complete known steps in one block until a result or user choice changes the plan; return only decision-relevant findings.';
export const teaching='Carry known steps through validation in one block. Keep raw results in Python; return the requested evidence, not intermediate tables. If interpretation changes the next step, show the relevant excerpt first.';
export const evidencePlugin={name:'evidence-teaching',setup(build){
 build.onLoad({filter:/[\\/]codeact[\\/]native-instructions\.ts$/},async ({path:file})=>{
  const source=await fs.readFile(file,'utf8');
  if(source.split(current).length!==2)throw Error('原教学锚点已变更，需重新冻结实验');
  return {contents:source.replace(current,teaching),loader:'ts',resolveDir:path.dirname(file)};
 });
}};
