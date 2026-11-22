import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import path from 'node:path';
const MAX_FRAME=20*1024*1024;

function interpreter(){
  if(process.env.PIMOON_PYTHON){
    if(!path.isAbsolute(process.env.PIMOON_PYTHON))throw Error('PIMOON_PYTHON must be an absolute path');
    return process.env.PIMOON_PYTHON;
  }
  const names=process.platform==='win32'?['python.exe','python3.exe']:['python3','python'];
  for(const name of names)for(const dir of (process.env.PATH??'').split(path.delimiter)){
    if(!path.isAbsolute(dir))continue;
    const exe=path.join(dir,name);
    try{accessSync(exe,constants.X_OK);return exe;}catch{/* 继续检查 PATH。 */}
  }
  throw Error('Python 3.12+ not found; set PIMOON_PYTHON to its absolute path');
}

export class Decoder {
  constructor(emit){this.emit=emit;this.header=Buffer.alloc(17);this.used=0;this.data=null;this.offset=0;}
  push(chunk){
    let offset=0;
    while(offset<chunk.length){
      if(!this.data){
        const n=Math.min(17-this.used,chunk.length-offset);
        chunk.copy(this.header,this.used,offset,offset+n);this.used+=n;offset+=n;
        if(this.used<17)continue;
        if(this.header.toString('ascii',0,4)!=='CA02')throw Error('Invalid protocol magic');
        const size=this.header.readUInt32LE(13);
        if(size>MAX_FRAME)throw Error('Frame exceeds 20 MiB');
        this.frame={op:this.header[4],session:this.header.readUInt32LE(5),request:this.header.readUInt32LE(9)};
        this.data=Buffer.allocUnsafe(size);this.offset=0;
      }
      const n=Math.min(this.data.length-this.offset,chunk.length-offset);
      chunk.copy(this.data,this.offset,offset,offset+n);this.offset+=n;offset+=n;
      if(this.offset===this.data.length){
        const frame={...this.frame,data:this.data};this.data=null;this.used=0;this.emit(frame);
      }
    }
  }
}

// 每个实例独占一个进程和消息队列，迟到的帧不会进入重建后的会话。
export class WorkerChannel {
  constructor(cwd,worker,onStop){
    this.onStop=onStop;this.queue=[];this.waiters=[];
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP|PATHEXT|PIMOON_HOME|HOME|USERPROFILE|APPDATA|LOCALAPPDATA)$/i.test(k)));
    const child=this.child=spawn(interpreter(),['-X','utf8','-B',worker],{cwd,env,stdio:['pipe','pipe','pipe'],windowsHide:true});
    let stderr='';
    const decoder=new Decoder(frame=>{const waiter=this.waiters.shift();if(waiter)waiter.resolve(frame);else this.queue.push(frame);});
    child.stdout.on('data',chunk=>{if(!this.error)try{decoder.push(chunk);}catch(error){this.stop(error);}});
    child.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-2000);});
    child.once('close',()=>this.stop(Error('worker exited; Python state lost: '+stderr)));
    child.on('error',error=>this.stop(error));child.stdin.on('error',error=>this.stop(error));
  }
  next(){
    if(this.error)return Promise.reject(this.error);
    if(this.queue.length)return Promise.resolve(this.queue.shift());
    return new Promise((resolve,reject)=>this.waiters.push({resolve,reject}));
  }
  send(op,session,request,data){
    if(this.error)throw this.error;
    data=Buffer.from(data);if(data.length>MAX_FRAME)throw Error('Frame too large');
    const header=Buffer.alloc(17);header.write('CA02');header[4]=op;
    header.writeUInt32LE(session,5);header.writeUInt32LE(request,9);header.writeUInt32LE(data.length,13);
    const input=this.child.stdin;input.cork();input.write(header);input.write(data);input.uncork();
  }
  stop(error){
    if(this.error)return;
    this.error=error;this.onStop();this.queue.length=0;
    for(const waiter of this.waiters.splice(0))waiter.reject(error);
    this.child.stdin.destroy();this.child.kill('SIGKILL');this.child.ref();
  }
  refs(enabled){for(const item of [this.child,this.child.stdin,this.child.stdout,this.child.stderr])enabled?item.ref?.():item.unref?.();}
}
