import test from "node:test";
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import {sturmPCM} from "../src/krampus-sturm.js";

function connect(text,lang="de") {
  let socket;
  class Socket extends EventEmitter {
    constructor(url,options) {
      super();
      socket=this;
      this.url=url;
      this.headers=options.headers;
    }
    send(json){this.request=JSON.parse(json);}
    close(){this.closed=true;}
    terminate(){this.closed=true;}
    receive(type,fields={}){this.emit("message",Buffer.from(JSON.stringify({type,...fields})));}
  }
  const result=sturmPCM(text,lang,{key:"test-key",Socket});
  socket.receive("session.created");
  return {socket,result};
}

test("Sturm requests one Ash line in the selected language and assembles PCM in order", async()=>{
  for(const [lang,text] of [["de","Schaut auf die Karte."],["ru","Где знак?"],["en","Look at the map."]]){
    const {socket,result}=connect(text,lang);
    assert.equal(socket.url,"wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1");
    assert.equal(socket.headers.Authorization,"Bearer test-key");
    const {response}=socket.request;
    assert.deepEqual(response.audio.output,{voice:"ash",format:{type:"audio/pcm",rate:24000}});
    assert.deepEqual(response.input,[{type:"message",role:"user",content:[{type:"input_text",text}]}]);
    socket.receive("response.output_audio.delta",{delta:"AQI="});
    socket.receive("response.output_audio_transcript.delta",{delta:text.toLowerCase().slice(0,-1)});
    socket.receive("response.output_audio.delta",{delta:"AwQ="});
    socket.receive("response.done",{response:{status:"completed"}});
    assert.deepEqual(await result,Buffer.from([1,2,3,4]));
    assert.equal(socket.closed,true);
  }
});

test("Sturm rejects additions, missing words, incomplete streams, and provider errors",async()=>{
  for(const transcript of ["Die Tür.", "Öffnet die Tür. Und jetzt rennt!", ""]){
    const {socket,result}=connect("Öffnet die Tür.");
    socket.receive("response.output_audio.delta",{delta:"AQI="});
    socket.receive("response.output_audio_transcript.delta",{delta:transcript});
    socket.receive("response.done",{response:{status:"completed"}});
    await assert.rejects(result,/line changed/);
    assert.equal(socket.closed,true);
  }
  for(const event of ["response.done","error","close"]){
    const {socket,result}=connect("Schaut auf die Karte.");
    if(event==="close")socket.emit("close");
    else socket.receive(event,{response:{status:"incomplete"}});
    await assert.rejects(result,/Sturm voice/);
    assert.equal(socket.closed,true);
  }
  await assert.rejects(sturmPCM("Hallo","de",{key:""}),/unavailable/);
});
