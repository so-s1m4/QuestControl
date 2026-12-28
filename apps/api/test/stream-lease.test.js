import {test} from "node:test";
import assert from "node:assert/strict";
import {watch} from "../src/external-camera-streams.js";

const sdp="v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=recvonly\r\n";
test("a revoked grant closes an already established media lease",{timeout:2000},async()=>{
  let authorized=true;
  const {promise,resolve}=Promise.withResolvers();
  const request=async(url,{signal})=>new Response(new ReadableStream({start(controller){
    signal.addEventListener("abort",()=>{controller.close();resolve();});
    controller.enqueue(Buffer.from('{"type":"answer",'));
    controller.enqueue(Buffer.from('"sdp":"v=0"}\n'));
  }}));
  assert.deepEqual(await watch({request,sdp,interval:10,allowed:async()=>authorized}),{type:"answer",sdp:"v=0"});
  authorized=false;
  await promise;
});
test("no secrets are echoed from media errors",async()=>{
  for(const [status,code] of [[409,"CAMERA_OFFLINE"],[500,"CAMERA_MEDIA_UNAVAILABLE"],[404,"CAMERA_NOT_FOUND"]]){
    await assert.rejects(watch({sdp,request:async()=>new Response("SECRET",{status})}),{message:code});
  }
});
