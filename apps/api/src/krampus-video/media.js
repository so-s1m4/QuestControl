import {spawn} from "node:child_process";
import {createInterface} from "node:readline";
import fs from "node:fs/promises";
import path from "node:path";
import {once} from "node:events";

export const radius=40;
const second=()=>Math.floor(Date.now()/1000);
export const markTime=date=>Math.round(new Date(date).getTime()/1000);
export const matches=(stamp,markers)=>markers.some(at=>stamp>=at-radius && stamp<at+radius);

// Fixed one-second GOPs on the server's UTC clock, including across reconnects.
// Keep only complete segments. The first CSV entry has a synthetic start of 0.
export function captureArgs(url,prefix="part"){
  const input=url?["-rtsp_transport","tcp","-allowed_media_types","video","-timeout","6000000"]
    :["-f","h264","-probesize","65536","-analyzeduration","500000"];
  return ["-nostdin","-hide_banner","-loglevel","error",...input,"-use_wallclock_as_timestamps","1",
    "-copyts","-threads","1","-i",url||"pipe:0","-map","0:v:0","-an","-sn","-dn","-map_metadata","-1",
    "-vf","fps=12,select='if(isnan(prev_selected_t),eq(mod(pts,12),0),1)',scale=w=min(1280\\,iw):h=-2",
    "-c:v","libx264","-preset","veryfast","-tune","zerolatency","-pix_fmt","yuv420p",
    "-crf","23","-maxrate","2M","-bufsize","3M","-g","12","-keyint_min","12",
    "-sc_threshold","0","-bf","0","-threads","1","-f","segment","-segment_format","mpegts",
    "-segment_time","1","-segment_list","pipe:1","-segment_list_type","csv",
    "-reset_timestamps","1",prefix+"%08d.ts"];
}

export function relayUrl(base,key){
  if(!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,255}$/.test(key||""))throw Error("Invalid stream key");
  const url=new URL(base);
  if(url.protocol!=="rtsp:" || url.username || url.password)throw Error("Private RTSP relay required");
  url.pathname="/"+key;
  return url.href;
}

export class CameraFeed {
  constructor(directory,url,authorize){
    this.authorize=authorize;
    this.directory=directory;
    this.url=url;
    this.parts=new Map();
    this.tail=Promise.resolve();
    this.last=0;
    this.since=0;
    this.retry=0;
    this.attempt=0;
    this.markers=[];
  }

  status(){
    const age=second()-this.last;
    return {online:age>=0 && age<=5,buffer:age<=5?Math.min(radius,this.last-this.since):0};
  }

  async start(){
    await fs.mkdir(this.directory,{recursive:true,mode:0o700});
    const scratch=this.scratch??=await fs.mkdtemp(path.join(this.directory,"live-"));
    const auth=this.authorize && await this.authorize();
    this.started=second();
    const child=spawn("ffmpeg",captureArgs(auth?null:this.url,"part"+(++this.attempt)+"-"),
      {cwd:scratch,env:{PATH:process.env.PATH},stdio:[auth?"pipe":"ignore","pipe","ignore"]});
    if(auth){
      // A private lease per angle. Never put the relay credential in argv or logs.
      const source=spawn("krampus-video",[this.url],{env:{PATH:process.env.PATH},stdio:["pipe","pipe","ignore"]});
      source.stdin.on("error",()=>{});
      source.on("error",()=>child.kill());
      source.on("close",()=>{if(this.child===child)this.failed=true;});
      child.stdin.on("error",()=>source.kill());
      child.once("close",()=>source.kill());
      source.stdout.pipe(child.stdin);
      source.stdin.end(auth);
    }
    this.child=child;
    this.done=new Promise(resolve=>{
      child.on("error",()=>{this.failed=true;});
      child.once("close",()=>{this.failed=true;resolve();});
    });
    const output=createInterface({input:child.stdout});
    output.on("line",line=>{
      const [name,start,end]=line.split(",");
      const stamp=Math.round(+end)-1;
      if(!/^part\d+-\d+\.ts$/.test(name))return;
      if(!Number.isSafeInteger(stamp) || Math.abs(second()-stamp)>10 ||
        Math.abs(+end-stamp-1)>.01 || (+start!==0 && Math.abs(+start-stamp)>.01)){
        void fs.rm(path.join(scratch,name),{force:true}).catch(()=>{});
        return;
      }
      this.tail=this.tail.then(async()=>{
        const file=path.join(scratch,name);
        if((await fs.stat(file)).size===0)return;
        this.parts.set(stamp,file);
        if(stamp!==this.last)this.since=stamp;
        this.last=stamp+1;
        await this.commit();
      }).catch(()=>{this.failed=true;});
    });
  }

  async commit(){
    for(const [stamp,file] of this.parts){
      if(matches(stamp,this.markers)){
        // All overlapping events share this file. Only closed segments are visible to readers.
        await fs.rename(file,path.join(this.directory,stamp+".ts"));
      }else if(stamp<second()-radius-8){
        await fs.unlink(file);
      }else continue;
      this.parts.delete(stamp);
    }
  }

  async refresh(markers,record){
    this.markers=markers;
    this.tail=this.tail.then(()=>this.commit()).catch(()=>{this.failed=true;});
    await this.tail;
    const timeout=this.authorize && !this.last?50:12;
    if(this.child && (this.failed || second()-Math.max(this.started,this.last)>timeout)){
      await this.stopInput();
      this.retry=second()+2;
    }
    if(!this.child && record && second()>=this.retry){
      this.failed=false;
      await this.start();
    }
  }

  // A reconnect keeps completed pre-roll segments until the next event or expiry.
  async stopInput(){
    if(!this.child)return;
    const child=this.child;
    child.kill("SIGINT");
    const force=setTimeout(()=>child.kill("SIGKILL"),2000);
    await this.done;
    clearTimeout(force);
    await this.tail;
    this.child=null;
    this.last=0;
    this.since=0;
    const keep=new Set(this.parts.values());
    for(const name of await fs.readdir(this.scratch)){
      const file=path.join(this.scratch,name);
      if(!keep.has(file))await fs.rm(file,{force:true});
    }
  }

  async close(){
    await this.stopInput();
    await this.tail;
    this.parts.clear();
    if(this.scratch)await fs.rm(this.scratch,{recursive:true,force:true});
    this.scratch=null;
  }
}

export function spans(stamps){
  const ranges=[];
  for(const n of [...new Set(stamps)].sort((a,b)=>a-b)){
    const last=ranges.at(-1);
    if(last && last[1]===n)last[1]++;
    else ranges.push([n,n+1]);
  }
  return ranges;
}

export async function ranges(directory,cutoff){
  const files=await fs.readdir(directory).catch(e=>{if(e.code==="ENOENT")return [];throw e;});
  return spans(files.filter(f=>/^\d{10}\.ts$/.test(f)).map(f=>Number(f.slice(0,-3))).filter(n=>n>=cutoff));
}

// Build a seekable MP4 without another encode. The playlist only contains
// server-validated integer names relative to the camera's own directory.
export async function remux(directory,from,to,out){
  if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||to<=from||to-from>radius*2)throw Error("Invalid range");
  const names=Array.from({length:to-from},(_,i)=>"file '"+(from+i)+".ts'\nduration 1\n").join("");
  const input=out+".txt";
  await fs.writeFile(input,names,{mode:0o600});
  try{
    const child=spawn("ffmpeg",["-nostdin","-loglevel","error","-f","concat","-safe","1","-i",input,
      "-map","0:v:0","-an","-c","copy","-movflags","+faststart",out],{cwd:directory,stdio:"ignore",timeout:20000});
    const [exit]=await once(child,"close");
    if(exit!==0)throw Error("Clip not available");
  }finally{await fs.rm(input,{force:true});}
}
