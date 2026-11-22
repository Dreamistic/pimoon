import { spawn } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {once} from 'node:events';
const base=path.resolve('.tmp/tests/pimoon-runtime');await fs.mkdir(base,{recursive:true});
const resources=await fs.mkdtemp(path.join(base,'resources-'));await fs.mkdir(path.join(resources,'pimoon'));
for(const file of ['worker.py','process_api.py','parallel.py','execution.py','feedback.py','observations.py','worker_hooks.py'])await fs.copyFile(path.join('src/pimoon',file),path.join(resources,'pimoon',file));
process.env.PIMOON_RESOURCE_DIR=resources;
const {Runtime,Decoder}=await import('../../src/pimoon/runtime.mjs');
async function runTest(fn,tools=[],observe=true,options={}){const cwd=await fs.mkdtemp(path.join(base,'case-'));const runtime=new Runtime({cwd,tools,observe,...options});try{await runtime.ready;await fn(runtime,cwd);}finally{runtime.close();}}
test('同一行多断言只标出失败语句',()=>runTest(async runtime=>{
 const result=await runtime.run('label="中文"; assert label; assert not label; print("unexpected")',context);
 assert.equal(result.isError,true);assert.match(result.content[0].text,/UTF-8 byte column \d+: (?:assert )?not label/);
}));
const context={tools:[],executeTool:async()=>{throw Error('unexpected tool');}};

test(`Python 可新建外部文件，覆盖和破坏性操作走受控入口，凭据保护保留`,async()=>{
 const outside=await fs.mkdtemp(path.join(base,'external-'));
 const protectedDir=path.join(outside,'credentials');await fs.mkdir(protectedDir);
 await fs.writeFile(path.join(protectedDir,'secret.txt'),'SYNTHETIC_SECRET');
 await fs.writeFile(path.join(outside,'events.jsonl'),' {"value":20}\n{"value":22}\n');
 await fs.writeFile(path.join(outside,'helper.py'),'def total(rows):\n    return sum(row["value"] for row in rows)\n');
 await fs.writeFile(path.join(outside,'large.txt'),'x'.repeat(4*1024*1024+1));
 await fs.writeFile(path.join(outside,'binary.txt'),Buffer.from([255]));
 await runTest(async(runtime,cwd)=>{
  await fs.symlink(protectedDir,path.join(cwd,'credential-link'),'junction');
  await fs.symlink(outside,path.join(cwd,'external-link'),'junction');
  const setup=`from pathlib import Path
import sys, json, os
external=Path(${JSON.stringify(outside)})
sys.path.insert(0,str(external))
from helper import total
rows=[json.loads(line) for line in (external / "events.jsonl").read_text(encoding="utf-8").splitlines()]
assert total(rows)==42
assert (external / "events.jsonl").name in os.listdir(external)
assert "native_read" not in globals()
assert Path("external-link/events.jsonl").read_text().strip().startswith('{')
print(total(rows))`;
  const result=await runtime.run(setup,context);assert.equal(result.isError,false,result.content[0].text);
  const next=await runtime.run('assert total(rows)==42\nassert os.environ["PIMOON_HOME"]\nassert isinstance(os.listdir(),list)\nassert isinstance(list(os.scandir()),list)\nprint("persistent")',context);assert.equal(next.isError,false,next.content[0].text);
  const externalWrite=await runtime.run('(external / "new.txt").write_text("allowed")\nPath("external-link/new-via-link.txt").write_text("allowed")',context);
  assert.equal(externalWrite.isError,false,externalWrite.content[0].text);
  assert.equal(await fs.readFile(path.join(outside,'new.txt'),'utf8'),'allowed');
  assert.equal(await fs.readFile(path.join(outside,'new-via-link.txt'),'utf8'),'allowed');
  for(const code of [
   '(external / "events.jsonl").write_text("blocked")',
   '(external / "events.jsonl").unlink()',
   '(external / "events.jsonl").rename("moved.txt")',
   'Path("external-link/events.jsonl").write_text("blocked")',
   '(external / "credentials/secret.txt").read_text()',
   'Path("credential-link/secret.txt").read_text()',
   'import subprocess; subprocess.run(["python", "-V"])',
   'import socket; socket.socket()',
  ]){const denied=await runtime.run(code,context);assert.equal(denied.isError,true,code);assert.doesNotMatch(denied.content[0].text,/SYNTHETIC_SECRET/);}
  assert.equal(await fs.readFile(path.join(outside,'events.jsonl'),'utf8'),' {"value":20}\n{"value":22}\n');
  const write=await runtime.run('Path("summary.json").write_text(json.dumps({"total":total(rows)}))',context);assert.equal(write.isError,false,write.content[0].text);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(cwd,'summary.json'),'utf8')),{total:42});
 },[],false,{protectedPaths:[protectedDir]});
});

test('连续调用无需 print：自动预览前项、完整展示末项，所有调用只执行一次',async()=>{
 const tool={name:'send',parameters:{type:'object',properties:{text:{type:'string'}}}};let calls=0;
 await runTest(async runtime=>{
  const ctx={tools:[tool],executeTool:async(_name,args)=>({isError:false,result:{content:[{type:'text',text:`sent-${++calls}:${args.text}`}]}})};
  const result=await runtime.run('send(text="first")\nsend(text="second")',ctx);
  assert.equal(result.isError,false);assert.equal(calls,2);assert.match(result.content[0].text,/0: sent-1:first/);assert.match(result.content[0].text,/sent-2:second/);
  assert.equal(result.details.metrics.auto_results,1);
  const next=await runtime.run('assert _results==["sent-1:first","sent-2:second"]',context);
  assert.equal(next.isError,false,next.content[0].text);
  const retained=await runtime.run('assert _=="sent-2:second"',context);assert.equal(retained.isError,false);
 },[tool],false);
});

test('循环自动反馈有界、完整值可在同一单元格读取，显式 print 不重复',async()=>{
 const tool={name:'read',parameters:{type:'object',properties:{path:{type:'string'}}}};let calls=0;
 await runTest(async runtime=>{
  const ctx={tools:[tool],executeTool:async(_name,args)=>{calls++;return{isError:false,result:{content:[{type:'text',text:args.path+":"+"x".repeat(5000)}]}};}};
  const result=await runtime.run('for i in range(12):\n read(path=str(i))\nassert len(_results)==8\nassert _results[0].startswith("4:")\nsaved_results=list(_results)',ctx);
  assert.equal(result.isError,false,result.content[0].text);assert.equal(calls,12);assert.equal(result.details.metrics.auto_results,12);
  assert.match(result.content[0].text,/omitted=4/);assert.ok(result.content[0].text.length<5000);
  const kept=await runtime.run('len(saved_results[-1])',context);assert.equal(kept.content[0].text,'ok\n5003\n');
  const printed=await runtime.run('print(read(path="printed"))',ctx);assert.equal(printed.details.metrics.auto_results,0);assert.equal(printed.content[0].text,'ok\nprinted:'+"x".repeat(5000)+'\n');
  const assigned=await runtime.run('unshown=read(path="assigned")',ctx);assert.equal(assigned.content[0].text,'ok\ncalls: read=1');
 },[tool],false);
});

test('后项失败仍返回前项反馈，不执行剩余操作也不重放',async()=>{
 const tool={name:'write',parameters:{type:'object',properties:{path:{type:'string'}}}};const calls=[];
 await runTest(async runtime=>{
  const result=await runtime.run('write(path="first")\nwrite(path="fail")\nwrite(path="unreachable")',{tools:[tool],executeTool:async(_name,args)=>{calls.push(args.path);return{isError:args.path==='fail',result:{content:[{type:'text',text:args.path==='fail'?'failed fixture':'completed first'}]}};}});
  assert.equal(result.isError,true);assert.deepEqual(calls,['first','fail']);assert.match(result.content[0].text,/completed first/);assert.match(result.content[0].text,/failed fixture/);
 },[tool],false);
});

test('无需 print 的数据处理与跨轮复用；赋值和 None 不回灌',()=>runTest(async runtime=>{
 const first=await runtime.run('rows=[{"name":"a","value":20},{"name":"b","value":22}]\nselected=[r["value"] for r in rows if r["value"]>20]\n{"count":len(selected),"total":sum(selected)}',context);
 assert.equal(first.isError,false);assert.deepEqual(JSON.parse(first.content[0].text.slice(3)),{count:1,total:22});assert.equal(first.details.metrics.expression_results,1);
 const next=await runtime.run('assert _["total"]==22\nrows[0]["value"]+=1\nsum(r["value"] for r in rows)',context);
 assert.equal(next.content[0].text,'ok\n43\n');assert.equal(next.details.metrics.python_pid,first.details.metrics.python_pid);
 for(const code of ['saved=rows','None','for r in rows:\n r["value"]','assert _==43']){
  const silent=await runtime.run(code,context);assert.equal(silent.content[0].text,'ok');assert.equal(silent.details.metrics.expression_results,0);
 }
 const printed=await runtime.run('print("once")',context);assert.equal(printed.content[0].text,'ok\nonce\n');
 const boolean=await runtime.run('False',context);assert.equal(boolean.content[0].text,'ok\nfalse\n');
 const empty=await runtime.run('""',context);assert.equal(empty.content[0].text,'ok\n\n');
},[],false));

test('末尾宿主调用与编译缓存只执行一次副作用，失败无需 print',async()=>{
 const tool={name:'write',parameters:{type:'object',properties:{path:{type:'string'}}}};let calls=0;
 await runTest(async runtime=>{
  const ctx={tools:[tool],executeTool:async()=>{calls++;return{isError:false,result:{content:[{type:'text',text:'changed once'}]}};}};
  for(let n=1;n<=2;n++){
   const result=await runtime.run('write(path="fixture")',ctx);assert.equal(calls,n);assert.equal(result.content[0].text,'ok\nchanged once\n');assert.equal(result.details.metrics.compile_cache_hit,n===2);
  }
  const failed=await runtime.run('write(path="fixture")',{tools:[tool],executeTool:async()=>({isError:true,result:{content:[{type:'text',text:'denied fixture'}]}})});
  assert.equal(failed.isError,true);assert.match(failed.content[0].text,/denied fixture/);
  const after=await runtime.run('assert "__pimoon_cell_result__" not in globals()\nassert _=="changed once"',context);assert.equal(after.content[0].text,'ok');
 },[tool],false);
});

test('异常保留已完成写入和原行号，不自动回显旧结果',()=>runTest(async(runtime,cwd)=>{
 await runtime.run('"previous"',context);
 const failure=await runtime.run('from pathlib import Path\nPath("kept.txt").write_text("kept")\n1/0',context);
 assert.equal(failure.isError,true);assert.match(failure.content[0].text,/<agent>"?, line 3/);assert.doesNotMatch(failure.content[0].text,/previous/);
 assert.equal(await fs.readFile(path.join(cwd,'kept.txt'),'utf8'),'kept');
 const syntax=await runtime.run('answer = (',context);assert.equal(syntax.isError,true);assert.match(syntax.content[0].text,/SyntaxError/);
 const future=await runtime.run('from __future__ import annotations\ndef f(x: Unknown): return x\nf.__annotations__',context);
 assert.equal(future.isError,false);assert.deepEqual(JSON.parse(future.content[0].text.slice(3)),{x:'Unknown'});
},[],false));

test('自动展示保留原始文本、截断信息和完整对象，循环对象不使执行失败',()=>runTest(async runtime=>{
 const result=await runtime.run('"原文"+"x"*50000',context);
 assert.equal(result.isError,false);assert.equal(result.details.metrics.display_truncated,true);assert.equal(result.details.metrics.output_complete,true);
 const next=await runtime.run('assert _.startswith("原文")\nassert len(_)==50002\nlen(_)',context);assert.equal(next.content[0].text,'ok\n50002\n');
 const keys=await runtime.run('{1:"number","1":"string"}',context);assert.deepEqual(JSON.parse(keys.content[0].text.slice(3)),{dict_entries:[[1,'number'],['1','string']]});
 const cyclic=await runtime.run('items=[]\nitems.append(items)\nitems',context);assert.equal(cyclic.isError,false);assert.match(cyclic.content[0].text,/cycle; inspect _/);
 const object=await runtime.run('class Item:\n def __repr__(self): raise RuntimeError("must not call repr")\nItem()',context);assert.equal(object.isError,false);assert.doesNotMatch(object.content[0].text,/must not call repr/);
},[],false));

test('结构化结果使用紧凑 JSON，分块输出保留 Unicode、计数与完整对象',()=>runTest(async runtime=>{
 const rows=Array.from({length:2000},(_,i)=>({name:`原文 ${i}\n保留空格`,value:i}));
 const expected=JSON.stringify(rows)+'\n';
 const result=await runtime.run('rows=[{"name":f"原文 {i}\\n保留空格","value":i} for i in range(2000)]\nrows',context);
 assert.equal(result.isError,false);assert.equal(result.details.metrics.output_chars,expected.length);
 assert.equal(result.details.metrics.stdout_chars,expected.length);assert.equal(result.details.metrics.stderr_chars,0);
 assert.equal(result.details.metrics.output_complete,true);
 const retained=await runtime.run('assert _ is rows\nassert _last_output==json.dumps(rows,ensure_ascii=False,separators=(",",":"))+"\\n"\nrows[:1]',context);
 assert.equal(retained.content[0].text,'ok\n'+JSON.stringify(rows.slice(0,1))+'\n');
 const large=await runtime.run('["原文"*600000]',context);
 assert.equal(large.details.metrics.output_complete,false);assert.equal(large.details.metrics.retained_output_chars,1024*1024);
 assert.equal(large.details.metrics.output_chars,1200005);
 const kept=await runtime.run('assert len(_[0])==1200000\nlen(_last_output)',context);
 assert.equal(kept.content[0].text,'ok\n1048576\n');
},[],false));

test('自动显示图片结果不重复输出 Base64，完整对象与原始图片块仍可用',async()=>{
 const tool={name:'read',parameters:{type:'object',properties:{}},outputSchema:{type:'object'}};
 const image={type:'image',data:'SYNTHETIC_BASE64',mimeType:'image/png'};
 await runTest(async runtime=>{
  const result=await runtime.run('read()',{tools:[tool],executeTool:async()=>({isError:false,result:{content:[image],structuredContent:{items:[image]}}})});
  assert.equal(result.isError,false);assert.doesNotMatch(result.content[0].text,/SYNTHETIC_BASE64/);assert.deepEqual(result.content[1],image);
  const kept=await runtime.run('assert _["items"][0]["data"]=="SYNTHETIC_BASE64"',context);assert.equal(kept.content[0].text,'ok');
 },[tool],false);
});

test('真实 Python 持久性与 live-object 预览/回读',()=>runTest(async runtime=>{
 const first=await runtime.run('counter=41\nrows=list(range(1000))\nprint(rows)',context);
 assert.match(first.content[0].text,/@o1/);assert.equal(first.details.metrics.auto_observations,1);
 const pid=first.details.metrics.python_pid;
 const second=await runtime.run('counter+=1\nrows[0]=42\nassert get_observation("@o1")[0]==42\nassert counter==42\nprint(counter)',context);
 assert.equal(second.isError,false);assert.equal(second.details.metrics.python_pid,pid);assert.equal(second.details.metrics.observation_readbacks,1);
}));

test('读取失败捕获后仍保留，stderr 独立计数',()=>runTest(async runtime=>{
 const tool={name:'read',parameters:{type:'object',properties:{path:{type:'string'},mode:{type:'string'}}}};
 const result=await runtime.run('import sys\ntry: read(path="missing.txt",mode="raw")\nexcept ToolError as error: assert error.code=="FILE_NOT_FOUND"\nprint("err",file=sys.stderr)',{
  tools:[tool],executeTool:async()=>({isError:true,result:{content:[{type:'text',text:'missing'}],details:{status:'failed',error:{code:'FILE_NOT_FOUND'}}}})
 });
 assert.equal(result.isError,false,result.content[0].text);assert.equal(result.details.metrics.internal_tool_calls,1);assert.equal(result.details.metrics.stderr_chars,4);assert.equal(result.details.metrics.tool_failure_count,1);
}));

test('异常与大输出的不完整状态均可见',()=>runTest(async runtime=>{
 const failure=await runtime.run('raise ValueError("synthetic failure")',context);assert.equal(failure.isError,true);assert.match(failure.content[0].text,/synthetic failure/);
 const result=await runtime.run('import sys\nwritten=sys.stdout.write("x"*(1024*1024+20))',context);
 assert.equal(result.details.metrics.output_complete,false);assert.equal(result.details.metrics.output_chars,1024*1024+20);assert.match(result.content[0].text,/Output retention incomplete/);
}));

test('取消清空内存但不回滚文件，下一次启动新 worker',()=>runTest(async(runtime,cwd)=>{
 const pid=runtime.workerInfo.pid;const abort=new AbortController();
 const pending=runtime.run('keep=42\nwith open("kept.txt","w") as file:\n file.write("kept")\nwhile True: pass',context,abort.signal);
 const rejected=assert.rejects(pending,/cancel/i);
 // 等待正文可见而非仅等待文件创建，避免在缓冲写入完成前取消。
 for(let n=0;n<200;n++){if(await fs.readFile(path.join(cwd,'kept.txt'),'utf8').catch(()=>null)==='kept')break;await new Promise(r=>setTimeout(r,10));}
 abort.abort();await rejected;assert.equal(runtime.hasState,false);assert.equal(await fs.readFile(path.join(cwd,'kept.txt'),'utf8'),'kept');
 const result=await runtime.run('assert "keep" not in globals()\nprint("fresh")',context);assert.equal(result.isError,false);assert.notEqual(result.details.metrics.python_pid,pid);
}));

test('取消并行调用不等待宿主清理，同一会话可立即继续',{timeout:5000},()=>runTest(async runtime=>{
 const tool={name:'read',parameters:{type:'object',properties:{path:{type:'string'}}}};
 const controller=new AbortController(),signals=[];
 let finish;
 const cleanup=new Promise(resolve=>{finish=resolve;});
 try{
  const pending=runtime.run('parallel([(read,{"path":"a"}),(read,{"path":"b"})])',{tools:[tool],executeTool:async(_name,_args,{signal})=>{
   signals.push(signal);if(signals.length===2)controller.abort();await cleanup;throw Error('late failure');
  }},controller.signal);
  await assert.rejects(pending,/cancel/i);assert.equal(signals.length,2);assert.ok(signals.every(s=>s.aborted));
  const next=await runtime.run('print("recovered")',context);assert.match(next.content[0].text,/recovered/);
 }finally{finish();}
},[{name:'read',parameters:{type:'object',properties:{path:{type:'string'}}}}]));

test('结构化宿主失败抛异常并阻止依赖步骤',async()=>{
 const tool={name:'read',parameters:{type:'object',properties:{path:{type:'string'}}},outputSchema:{type:'object'}};
 await runTest(async runtime=>{
  const result=await runtime.run('value=read(path="missing.txt")\nraise AssertionError("must not continue")',{tools:[tool],executeTool:async()=>({isError:true,result:{content:[{type:'text',text:'synthetic read failure'}],structuredContent:{ok:false}}})});
  assert.equal(result.isError,true);assert.equal(result.details.metrics.tool_failure_count,1);assert.match(result.content[0].text,/synthetic read failure/);assert.doesNotMatch(result.content[0].text,/AssertionError: must not continue/);
 },[tool]);
});

for(const reason of ['cancelled','timeout'])test(`CodeAct ${reason} 向宿主命令传递取消并可重建运行时`,()=>runTest(async runtime=>{
 const tool={name:'bash',parameters:{type:'object',properties:{command:{type:'string'}}}};
 const controller=new AbortController();let interrupted=false;
 const tools={tools:[tool],executeTool:async(_name,_args,{signal})=>{
  assert.ok(signal instanceof AbortSignal);
  await new Promise(resolve=>{
   const fallback=setTimeout(resolve,2000);
   signal.addEventListener('abort',()=>{interrupted=true;clearTimeout(fallback);resolve();},{once:true});
   if(reason==='cancelled')controller.abort();
  });
  throw Error('host command stopped');
 }};
 await assert.rejects(runtime.run('bash(command="fixture")',tools,controller.signal));
 assert.equal(interrupted,true);assert.equal(runtime.lastMetrics.outcome,reason);assert.equal(runtime.hasState,false);
 const recovered=await runtime.run('print("recovered")',context);
 assert.equal(recovered.isError,false);
},[{name:'bash',parameters:{type:'object',properties:{command:{type:'string'}}}}],false,{timeoutMs:1000}));

test('桌面普通输出保留定向 read 全文和 grep 匹配行，不做二次预览',async()=>{
 const tools=['read','grep'].map(name=>({name,parameters:{type:'object',properties:{}},...(name==='grep'?{outputSchema:{type:'object'}}:{})}));
 const text='<read newline="crlf">\n'+'x'.repeat(2100)+'\n.message.user { border-radius: 20px; }\n</read>';
 const match={regions:[{path:'App.css',lines:[{line:614,text:'border-radius: 20px;'}]}],truncated:false};
 await runTest(async runtime=>{
  const result=await runtime.run('print(read())\nprint(grep())',{tools,executeTool:async name=>({isError:false,result:{content:[{type:'text',text}],...(name==='grep'?{structuredContent:match}:{})}})});
  assert.equal(result.isError,false);assert.ok(result.content[0].text.includes(text));assert.match(result.content[0].text,/614/);assert.match(result.content[0].text,/border-radius: 20px/);assert.doesNotMatch(result.content[0].text,/@o\d|preview_complete/);
  assert.equal(result.details.metrics.auto_observations,0);
  const selected=await runtime.run('observe(list(range(1000)), limit=2)',context);assert.match(selected.content[0].text,/"shown": 2/);
 },tools,false);
});

test('宿主图片随 CodeAct 父结果原样返回，不残留到下一次执行',async()=>{
 const tool={name:'read',parameters:{type:'object',properties:{path:{type:'string'}}}};
 const image={type:'image',data:Buffer.from('fixture image').toString('base64'),mimeType:'image/png'};
 await runTest(async runtime=>{
  const result=await runtime.run('print(read(path="sample.png"))',{tools:[tool],executeTool:async()=>({isError:false,result:{content:[{type:'text',text:'image loaded'},image]}})});
  assert.equal(result.isError,false);assert.match(result.content[0].text,/image loaded/);assert.deepEqual(result.content[1],image);
  const next=await runtime.run('print("next")',context);assert.equal(next.content.length,1);
 },[tool],false);
});

test('普通成功输出只保留状态和原文，耗时留在指标中',()=>runTest(async runtime=>{
 const empty=await runtime.run('pass',context);assert.equal(empty.content[0].text,'ok');
 const printed=await runtime.run('print("原始结果")',context);assert.equal(printed.content[0].text,'ok\n原始结果\n');assert.ok(printed.details.metrics.host_ms>=0);
 const failed=await runtime.run('raise ValueError("kept failure")',context);assert.match(failed.content[0].text,/^error\n/);assert.match(failed.content[0].text,/kept failure/);
},[],false));

test('旧手工并发和进程别名不再暴露',()=>runTest(async runtime=>{
 const result=await runtime.run('assert "batch" not in globals()\nassert "process_run" not in globals()\nassert not hasattr(functions,"process_run")',context);
 assert.equal(result.isError,false,result.content[0].text);
},[],false));

test('预热只初始化，不执行代码；首次执行复用已就绪的 Python',()=>runTest(async runtime=>{
 const pid=runtime.workerInfo.pid;
 assert.equal(runtime.hasState,false);
 const result=await runtime.run('answer=42\nprint(answer)',context);
 assert.equal(result.details.metrics.python_pid,pid);assert.equal(runtime.hasState,true);
},[],false));

test('不同会话的预热进程不共享变量',()=>runTest(async first=>{
 await first.run('private_value=42',context);
 await runTest(async second=>{
  assert.notEqual(first.workerInfo.pid,second.workerInfo.pid);
  const result=await second.run('assert "private_value" not in globals()\nprint("isolated")',context);
  assert.equal(result.isError,false);assert.match(result.content[0].text,/isolated/);
 },[],false);
 const preserved=await first.run('assert private_value==42',context);assert.equal(preserved.isError,false);
},[],false));

test('Python 意外退出后标记内存丢失，下一次调用重新初始化',()=>runTest(async runtime=>{
 const pid=runtime.workerInfo.pid;
 await assert.rejects(runtime.run('private_value=42\nimport os\nos._exit(1)',context),/worker exited|state lost/i);
 assert.equal(runtime.hasState,false);
 const recovered=await runtime.run('assert "private_value" not in globals()\nassert os.path.basename("restored.txt")=="restored.txt"\nprint("recovered")',context);
 assert.equal(recovered.isError,false);assert.notEqual(recovered.details.metrics.python_pid,pid);
},[],false));

test('预热尚未完成即可幂等关闭，不留下可用内存状态',async()=>{
 const cwd=await fs.mkdtemp(path.join(base,'early-close-'));
 const runtime=new Runtime({cwd,tools:[],observe:false});
 const exit=once(runtime.sessions.get(1).child,'exit');
 runtime.close();runtime.close();
 await assert.rejects(runtime.ready,/closed/);await exit;
 assert.equal(runtime.dead,true);assert.equal(runtime.hasState,false);
});

test('等待预热时取消并回收 Python',async()=>{
 const cwd=await fs.mkdtemp(path.join(base,'startup-cancel-'));
 const runtime=new Runtime({cwd,tools:[],observe:false}), controller=new AbortController();
 const exit=once(runtime.sessions.get(1).child,'exit');
 const pending=runtime.run('print("unreachable")',context,controller.signal);
 const rejected=assert.rejects(pending,/cancel/i);
 controller.abort();await rejected;await exit;
 assert.equal(runtime.dead,true);assert.equal(runtime.hasState,false);
});

test('预热启动失败不会产生未处理拒绝，实际调用保留失败',async()=>{
 const folder=await fs.mkdtemp(path.join(base,'startup-failure-'));
 const runtime=new Runtime({cwd:path.join(folder,'missing'),tools:[],observe:false});
 await assert.rejects(runtime.ready);
 await assert.rejects(runtime.run('print("unreachable")',context),/unavailable/);
 runtime.close();runtime.close();assert.equal(runtime.hasState,false);
});

test('协议完整接收20MiB分段数据并拒绝多一个字节的帧',()=>{
 const size=20*1024*1024,header=Buffer.alloc(17),frames=[];
 header.write('CA02');header.writeUInt32LE(size,13);
 const decoder=new Decoder(frame=>frames.push(frame));decoder.push(header);
 const chunk=Buffer.alloc(1024*1024,120);
 for(let i=0;i<20;i++)decoder.push(chunk);
 assert.equal(frames.length,1);assert.equal(frames[0].data.length,size);
 assert.ok(frames[0].data.equals(Buffer.alloc(size,120)));
 header.writeUInt32LE(size+1,13);assert.throws(()=>new Decoder(()=>{}).push(header),/20 MiB/);
});

test('显式 collect 关联 SDK 子调用，结构化失败进入逐项结果与部分失败',async()=>{
 const tool={name:'read',parameters:{type:'object',properties:{path:{type:'string'}}},outputSchema:{type:'object'}};
 await runTest(async runtime=>{
  const events=[];let id=0;
  const result=await runtime.run('items=parallel([(read,{"path":p}) for p in ["PRIVATE_PATH","missing"]],errors="collect")\nassert items[0]["ok"] and not items[1]["ok"]\nprint("PRIVATE_BODY")',{
   tools:[tool],executeTool:async()=>{const index=++id;return{toolCall:{id:`code/${index}`},isError:index===2,result:{content:[{type:'text',text:'PRIVATE_RESULT'}],structuredContent:{ok:index!==2}}};}
  },undefined,1,(type,fields)=>events.push({type,...fields}));
  const batch=events.find(event=>event.type==='schedule_end');
  assert.equal(batch.jobs,2);assert.equal(batch.failed,1);assert.equal(batch.peak_concurrency,2);
  const calls=events.filter(event=>event.type==='bridge_tool_end');
  assert.deepEqual(calls.map(event=>event.tool_call_id),['code/1','code/2']);
  assert.ok(calls.every(event=>event.schedule_id===batch.schedule_id));
  assert.deepEqual(calls.map(event=>event.schedule_index),[0,1]);
  assert.equal(result.details.metrics.outcome,'tool_partial_failure');
  assert.equal(result.details.metrics.metrics_complete,true);
  assert.equal(result.details.metrics.internal_tool_calls,2);assert.equal(result.details.metrics.internal_tool_failures,1);
  assert.doesNotMatch(JSON.stringify(events),/PRIVATE_PATH|PRIVATE_BODY|PRIVATE_RESULT/);
 },[tool],false);
});

test('展示截断与保留丢失分别记录，筛选行数与回读错误可复盘',()=>runTest(async runtime=>{
 const output=await runtime.run('print("x"*50000)',context);
 assert.equal(output.details.metrics.display_truncated,true);
 assert.equal(output.details.metrics.output_complete,true);
 assert.equal(output.details.metrics.retained_output_chars,50001);
 assert.equal(output.details.metrics.model_returned_text_chars,output.content[0].text.length);
 const selected=await runtime.run('observe(list(range(100)), limit=3)\ntry: get_observation("@o999")\nexcept LookupError: pass',context);
 assert.equal(selected.details.metrics.observation_input_rows,100);
 assert.equal(selected.details.metrics.observation_shown_rows,3);
 assert.equal(selected.details.metrics.observation_readback_errors,1);
},[],false));

test('超时与 worker 崩溃各有终态，重建事件明确不恢复内存',()=>runTest(async runtime=>{
 const events=[],observe=(type,fields)=>events.push({type,...fields});
 await assert.rejects(runtime.run('while True: pass',context,undefined,1,observe),/timeout/i);
 assert.equal(runtime.lastMetrics.outcome,'timeout');assert.equal(runtime.lastMetrics.metrics_complete,false);
 assert.equal(events.find(event=>event.type==='runtime_state_lost').reason,'timeout');
 const recovered=await runtime.run('print("fresh")',context,undefined,1,observe);
 assert.equal(recovered.details.metrics.outcome,'success');
 const reinitialized=events.find(event=>event.type==='runtime_reinitialized');
 assert.equal(reinitialized.state_restored,false);assert.notEqual(reinitialized.previous_python_pid,reinitialized.python_pid);
 await assert.rejects(runtime.run('import os\nos._exit(1)',context,undefined,1,observe),/state lost/i);
 assert.equal(runtime.lastMetrics.outcome,'runtime_crash');
 assert.ok(events.some(event=>event.type==='runtime_state_lost'&&event.reason==='worker_exit'));
},[],false,{timeoutMs:500}));

test('已取消的执行不误报成功，观测器失败不改变业务结果',()=>runTest(async runtime=>{
 const controller=new AbortController();controller.abort();
 await assert.rejects(runtime.run('pass',context,controller.signal),/cancel/i);
 assert.equal(runtime.lastMetrics.outcome,'cancelled');assert.equal(runtime.lastMetrics.metrics_complete,false);
 const result=await runtime.run('print("kept")',context,undefined,1,()=>{throw Error('observer failure');});
 assert.equal(result.isError,false);assert.equal(result.details.metrics.outcome,'success');
 const failed=await runtime.run('raise ValueError("PRIVATE_ERROR")',context);
 assert.equal(failed.details.metrics.outcome,'python_error');assert.equal(failed.details.metrics.error_type,'ValueError');
 assert.doesNotMatch(JSON.stringify(failed.details.metrics),/PRIVATE_ERROR/);
},[],false));

test(`常用库在预热就绪前绑定，无需 import，权限不扩大`,()=>runTest(async runtime=>{
 const {pythonPreloads}=await import('../../src/pimoon/codeact/preloads.ts');
 assert.deepEqual(runtime.workerInfo.preloaded,Array.from(pythonPreloads));
 assert.equal(runtime.hasState,false);
 const result=await runtime.run('assert json.loads("42")==42\nassert os.path.basename("a.txt")=="a.txt"\nassert Path("a.txt").name=="a.txt" and pathlib.Path is Path\nassert re.findall("[0-9]+","a42")==["42"]\nassert list(csv.reader(io.StringIO("a,b")))==[["a","b"]]\nassert math.isqrt(16)==4 and statistics.mean([1,3])==2\nassert datetime.date(2026,1,1).year==2026 and time.monotonic()>0\nassert collections.Counter("aba")["a"]==2\nassert list(itertools.chain([1],[2]))==[1,2]\nassert functools.reduce(lambda a,b:a+b,[1,2])==3\nassert sys.version_info.major==3\nassert base64.b64decode(base64.b64encode(b"hello"))==b"hello"\nassert isinstance(ast.parse("x=42"),ast.Module)\nassert list(difflib.unified_diff(["a"],["b"]))\nassert hashlib.sha256(b"hello").hexdigest()=="2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"\narchive=io.BytesIO()\nwith zipfile.ZipFile(archive,"w") as z: z.writestr("hello.txt","hello")\nwith zipfile.ZipFile(io.BytesIO(archive.getvalue())) as z: assert z.read("hello.txt")==b"hello"',context);
 assert.equal(result.isError,false,result.content[0].text);
 const denied=await runtime.run('subprocess.run(["node","--version"])',context);
 assert.equal(denied.isError,true);assert.match(denied.content[0].text,/not enabled/);
 const original=await runtime.run('Path("kept.txt").write_text("kept")',context);assert.equal(original.isError,false);
 const overwrite=await runtime.run('Path("kept.txt").write_text("bad")',context);assert.equal(overwrite.isError,true);assert.match(overwrite.content[0].text,/existing files require/);
},[],false,{}));
test('同名工具通过 functions 调用，不覆盖预载库；停用后库仍可用',()=>runTest(async runtime=>{
 const moduleTool={name:'os',parameters:{type:'object',properties:{}}};
 const result=await runtime.run('assert os.path.basename("a.txt")=="a.txt"\nassert functions.os()=="tool-result"',{tools:[moduleTool],executeTool:async()=>({isError:false,result:{content:[{type:'text',text:'tool-result'}]}})});
 assert.equal(result.isError,false,result.content[0].text);
 const disabled=await runtime.run('assert os.path.basename("a.txt")=="a.txt"\nassert not hasattr(functions,"os")',context);assert.equal(disabled.isError,false,disabled.content[0].text);
},[],false));


test('同一控制器的四个 worker 独立，超过上限不破坏已有会话',()=>runTest(async runtime=>{
 for(let id=1;id<=4;id++)assert.equal((await runtime.run(`v=${id}`,context,undefined,id)).isError,false);
 await assert.rejects(runtime.run('pass',context,undefined,5),/four-session/);
 for(let id=1;id<=4;id++)assert.equal((await runtime.run(`assert v==${id}`,context,undefined,id)).isError,false);
}));

test('宿主被强制终止，正在执行的 worker 也退出',async()=>{
 const cwd=await fs.mkdtemp(path.join(base,'orphan-'));
 const source=`import {Runtime} from ${JSON.stringify(new URL('../../src/pimoon/runtime.mjs',import.meta.url).href)};
 const rt=new Runtime({cwd:process.cwd(),tools:[]});await rt.run('Path("pid").write_text(str(os.getpid()))\\nwhile True: pass',{tools:[]});`;
 const host=spawn(process.execPath,['--input-type=module','-e',source],{cwd,stdio:'ignore',windowsHide:true});
 let pid;
 try{
  for(let n=0;n<200&&!pid;n++){pid=Number(await fs.readFile(path.join(cwd,'pid'),'utf8').catch(()=>''));if(!pid)await new Promise(r=>setTimeout(r,25));}
  assert.ok(pid,'worker started');const exit=once(host,'exit');host.kill('SIGKILL');await exit;
  for(let n=0;n<200;n++){try{process.kill(pid,0);}catch(error){if(error.code==='ESRCH')return;throw error;}await new Promise(r=>setTimeout(r,25));}
  assert.fail('worker survived host');
 }finally{if(host.exitCode===null&&host.signalCode===null)host.kill('SIGKILL');}
});
