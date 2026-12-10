import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

// One continuous PCM stream keeps the output device awake across the silence/speech boundary.
export function attachRadio(socket,config,isBusy){
  let busy=false;
  socket.on("krampus-radio",async(message,ack)=>{
    if(busy||isBusy()||message.room!==config.ROOM_ID||!/^[a-f0-9-]{36}$/.test(message.id))
      return ack({success:false,error:"ROOM_OR_PLAYER_UNAVAILABLE"});
    busy=true;
    const base=config.VPS_URL.replace(/^ws/,"http").replace(/\/(agent)?$/,"")+"/api/agent-radio/"+message.id+"/";
    const request=async(event)=>{
      const response=await fetch(base+event,{method:event==="audio"?"GET":"POST",
        headers:{"x-agent-id":config.AGENT_ID,authorization:"Bearer "+config.AGENT_TOKEN},signal:AbortSignal.timeout(6000)});
      if(!response.ok)throw new Error("Radio "+event+" "+response.status);
      return response;
    };
    let player,claimed=false,acknowledged=false;
    try{
      const response=await request("audio");
      const output=decodeURIComponent(response.headers.get("x-audio-device")||"")||config.AUDIO_DEVICE;
      const data=Buffer.from(await response.arrayBuffer());
      await request("claim");claimed=true;
      ack({success:true});acknowledged=true;
      const decoder=spawn("ffmpeg",["-v","error","-i","pipe:0","-t","90","-f","s16le","-ar","24000","-ac","1","pipe:1"],{stdio:["pipe","pipe","ignore"]});
      const chunks=[];
      decoder.stdout.on("data",chunk=>chunks.push(chunk));
      decoder.stdin.on("error",()=>{});
      const decoded=once(decoder,"close");decoder.stdin.end(data);
      if((await decoded)[0]!==0||!chunks.length)throw new Error("Invalid audio");
      const mpv=config.AUDIO_PLAYER==="mpv";
      const args=mpv?["--no-video",...(output?["--audio-device="+output]:[]),"-"]:
        ["-nodisp","-autoexit","-loglevel","error","-analyzeduration","1","-probesize","32","-f","wav","-i","pipe:0"];
      player=spawn(config.AUDIO_PLAYER,args,{stdio:["pipe","ignore","ignore"],env:{...process.env,...(!mpv&&output?{AUDIODEV:output,SDL_AUDIO_ALSA_DEFAULT_DEVICE:output}:{})}});
      const ended=once(player,"close").catch(()=>[-1]);
      player.stdin.on("error",()=>{});
      const pcm=Buffer.concat(chunks);
      const header=Buffer.from("524946460000000057415645666d74201000000001000100c05d000080bb0000020010006461746100000000","hex");
      header.writeUInt32LE(36+144000+pcm.length,4);header.writeUInt32LE(144000+pcm.length,40);
      player.stdin.write(header);player.stdin.write(Buffer.alloc(144000));
      await delay(3000);
      if(player.exitCode!==null||player.signalCode||!socket.connected)throw new Error("Player unavailable");
      await request("start");
      player.stdin.end(pcm);
      if((await ended)[0]!==0)throw new Error("Player failed");
      await request("finish");
    }catch(error){
      console.warn("Krampus radio playback:",error.message);
      if(claimed)await request("error").catch(()=>{});
      if(!acknowledged)ack({success:false,error:error.message});
    }finally{player?.kill();busy=false;}
  });
  return ()=>busy;
}
