import test from "node:test";
import assert from "node:assert/strict";
import {desktopHost,desktopTicket,targetFor} from "../src/vr-desktop.js";
const host="192.168.31.50";
const station={name:"SP06",ip:host,online:true};
const url=new URL("https://example.test/vr/sankt-poelten/vnc?stationHost=192.168.31.52");
const headers={host:"example.test",origin:"https://example.test"};
test("desktop requires an unambiguous online board station",()=>{
  assert.equal(targetFor([station],"SP06"),host);
  for(const name of ["SP14",host,"SP06/",""])assert.equal(targetFor([station],name),null);
  assert.equal(targetFor([station,{...station,name:"SP07"}],"SP06"),null);
  for(const online of [null,false])assert.equal(targetFor([{...station,online}],"SP06"),null);
});
test("desktop grant is origin-bound, single use and ignores any requested host",async()=>{
  const keys=new Map();
  const redis={setex:(key,ttl,v)=>{assert.equal(ttl,20);keys.set(key,v);},getdel:key=>{
    const v=keys.get(key);keys.delete(key);return v;
  }};
  const ticket=await desktopTicket(redis,host,"user","loc");
  const check=origin=>desktopHost({headers:{...headers,origin,"sec-websocket-protocol":ticket}},url,redis,s=>s);
  assert.equal(await check("https://other.test"),null);
  assert.equal(await check(headers.origin),host);
  assert.ok(!await check(headers.origin));
});
test("old panel launch or unrelated address cannot grant control",async()=>{
  const check=(desktop,ips)=>desktopHost({headers:{...headers,cookie:"quest_vr_poelten=abc"}},url,
    {get:()=>JSON.stringify({desktop}),hvals:()=>ips},s=>s);
  assert.equal(await check(undefined,["192.168.31.52"]),null);
  assert.equal(await check(true,[host]),null);
  assert.equal(await check(true,["192.168.31.52"]),"192.168.31.52");
});
