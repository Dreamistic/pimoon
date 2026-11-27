import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { ModelRequest } from "../cli/model-server.ts";
import { textTokens } from "../../src/pimoon/token-accounting.ts";
import { executionMetrics } from "./native-result.ts";
import { action, fixture } from "./native-fixture.ts";

afterEach(() => vi.unstubAllEnvs());
const study = process.env.PIMOON_EVIDENCE_STUDY === "1";
const arms = ["split-raw", "split-compact", "joined-raw", "joined-compact", "proof-raw", "proof-compact", "proof-cache", "proof-reread"] as const;
type Arm = typeof arms[number];
interface Finding { path: string; line: number; id: string; reason?: string }
interface Row extends Finding { status: string }
interface Packet { rows: Row[]; unknown: string[] }

/** 文件名、失败位置和原因随 seed 变化；金标不交给回环响应器。 */
async function seedInputs(cwd: string, seed: number) {
 const files = new Map<string,string>(), findings: Finding[] = [];
 const reports = Array.from({length:4}, (_,i)=>`report-${seed}-${i}.jsonl`);
 for(const [shard,file] of reports.entries()) {
  const lines=Array.from({length:20},(_,i)=>{
   const id=`t-${shard}-${i}`, failed=(i+seed+shard)%17===0 && shard!==1;
   const reason=failed?`原因 ${seed}/${shard}/${i}: expected Ω, got β`:"";
   if(failed)findings.push({path:file,line:i+1,id,reason});
   return JSON.stringify({id,status:failed?"FAIL":"PASS",reason,trace:`trace ${seed+3*i}: `+"normal timing sample; ".repeat(4)});
  });
  files.set(file,lines.join("\n"));
 }
 const missing=`unavailable-${seed}.jsonl`;
 files.set("manifest.json",JSON.stringify({reports:[...reports,missing]}));
 for(const [name,text] of files)await fs.writeFile(path.join(cwd,name),text);
 return {files,findings,unknown:[missing]};
}

const manifest='paths=json.loads(read(path="manifest.json",mode="raw"))["reports"]';
const gather=`jobs=[(read,{"path":p,"mode":"raw"}) for p in paths]
results=parallel(jobs,errors="collect")
unknown=[]
rows=[]
for p,r in zip(paths,results):
 if not r["ok"]:
  assert r.get("error_code")=="FILE_NOT_FOUND", r.get("error_code")
  unknown.append(p)
 else:
  for i,s in enumerate(r["value"].splitlines(),1):
   rows.append(dict(json.loads(s),path=p,line=i))`;
const emit=(rows:string)=>`print("DATA "+json.dumps({"rows":${rows},"unknown":unknown},ensure_ascii=False,separators=(",",":")))`;
const projection=(proof:boolean)=>`[{k:r[k] for k in ${proof?'("path","line","id","status","reason")':'("path","line","id","status")'}} for r in rows if r["status"]=="FAIL"]`;
const reread=`needed=sorted({r["path"] for r in rows if r["status"]=="FAIL"})
again=parallel([(read,{"path":p,"mode":"raw"}) for p in needed],errors="collect")
assert all(r["ok"] for r in again)
rows=[dict(json.loads(s),path=p,line=i) for p,r in zip(needed,again) for i,s in enumerate(r["value"].splitlines(),1)]`;

function toolTexts(request:ModelRequest):string[] {
 return request.messages.filter(m=>m.role==="tool").map(m=>{
  if(typeof m.content==="string")return m.content;
  if(Array.isArray(m.content))return m.content.map(b=>b?.text??"").join("\n");
  throw new Error("未知工具消息结构");
 });
}

/** 只读模型实际收到的 tool 消息，不访问工作区或 Python 状态。缺字段才请求补证。 */
function responder(arm:Arm) {
 const split=arm.startsWith("split"), proof=arm.startsWith("proof");
 const initial=arm.endsWith("raw")?"rows":projection(arm==="proof-compact");
 const inspect=`${gather}\n${emit(initial)}`;
 let supplements=0;
 return {get supplements(){return supplements;}, reply(req:ModelRequest){
  const texts=toolTexts(req),last=texts.at(-1);
  if(last===undefined)return action(split?`${manifest}\nprint("MANIFEST",paths)`:`${manifest}\n${inspect}`);
  if(split && texts.length===1 && last.includes("MANIFEST"))return action(inspect);
  const packet=last.split("\n").find(l=>l.startsWith("DATA "));
  if(!packet)throw new Error("证据未完整送达: "+last.slice(0,240));
  const {rows,unknown}:Packet=JSON.parse(packet.slice(5));
  const failures=rows.filter(r=>r.status==="FAIL");
  if(proof && failures.some(r=>typeof r.reason!=="string")){
   if(++supplements>1)throw new Error("重复补证");
   return action((arm==="proof-reread"?reread+"\n":"")+emit(projection(true)));
  }
  const findings=failures.map(({path,line,id,reason})=>({path,line,id,...(proof?{reason}:{})}));
  return {text:JSON.stringify({findings,unknown})};
 }};
}

async function sample(arm:Arm,seed:number){
 const observer=responder(arm);
 const f=await fixture(observer.reply,undefined,[],undefined,["execute","read"]);
 try {
  const corpus=await seedInputs(f.cwd,seed);
  const proof=arm.startsWith("proof");
  const task="按 manifest.json 顺序检查报告。返回失败行的路径、行号、ID"+(proof?"及原始失败原因":"")+"；缺失文件列入 unknown，不当作通过。不修改输入。";
  const start=performance.now();await f.runtime.session.prompt(task);const ms=Math.round(performance.now()-start);
  const final=f.runtime.session.messages.at(-1);
  if(final?.role!=="assistant")throw new Error("未收到最终答案");
  const answer=final.content.flatMap(b=>b.type==="text"?[b.text]:[]).join("");
  expect(JSON.parse(answer)).toEqual({findings:corpus.findings.map(({reason,...row})=>proof?{...row,reason}:row),unknown:corpus.unknown});
  expect((await fs.readdir(f.cwd)).sort()).toEqual([...corpus.files.keys()].sort());
  for(const [name,text] of corpus.files)expect(await fs.readFile(path.join(f.cwd,name),"utf8")).toBe(text);
  const blocks=f.results();
  expect(blocks.every(r=>!r.isError && executionMetrics(r).display_truncated===false)).toBe(true);
  const reads=blocks.flatMap(r=>(r.nestedCalls?.calls??[]).filter(c=>c.name==="read").map(c=>c.arguments?.path));
  expect([...new Set(reads)].sort()).toEqual([...corpus.files.keys(),...corpus.unknown].sort());
  expect(reads.length).toBe(corpus.files.size+1+(arm==="proof-reread"?new Set(corpus.findings.map(x=>x.path)).size:0));
  const requests=f.server.requests,returned=toolTexts(requests[requests.length-1] ?? {model:"",messages:[]});
  expect(returned).toHaveLength(blocks.length);
  const tokens=returned.reduce((s,t)=>s+textTokens(t),0);
  const exposures=requests.flatMap(toolTexts).reduce((s,t)=>s+textTokens(t),0);
  return {arm,seed,correct:true,requests:requests.length,blocks:blocks.length,reads:reads.length,rereads:reads.length-new Set(reads).size,supplements:observer.supplements,tokens,exposures,ms};
 } finally {await f.close();}
}

it("按真实回传证据判分，区分合块、缩减正文、内存补证与重新读取",async()=>{
 const samples=[];
 for(let seed=0;seed<(study?4:1);seed++){
  const base=seed%2===0?[...arms]:[...arms].reverse();
  const order=[...base.slice(seed),...base.slice(0,seed)];
  for(const arm of order)samples.push(await sample(arm,seed));
 }
 for(const s of samples){
  expect(s.requests).toBe(s.blocks+1);
  const repair=s.arm==="proof-cache"||s.arm==="proof-reread";
  expect(s.supplements).toBe(Number(repair));
  expect(s.rereads>0).toBe(s.arm==="proof-reread");
  expect(s.blocks).toBe(s.arm.startsWith("split")||repair?2:1);
 }
 if(study)console.log("EVIDENCE_STUDY "+JSON.stringify(samples));
},120000);
