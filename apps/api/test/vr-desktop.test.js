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

import {panelTicket,withDesktopAction} from "../src/vr-desktop.js";
test("ARVI handoff binds operator, location and station to a temporary launch",async()=>{
  let saved;
  const panel=await panelTicket({setex:(key,ttl,value)=>saved={key,ttl,value:JSON.parse(value)}},host,"SP06","u","loc");
  assert.match(panel,/^[\w-]{43}$/);
  assert.deepEqual(saved,{key:"vr-launch:"+panel,ttl:60,value:{userId:"u",locationId:"loc",desktop:true,target:{ip:host,name:"SP06"}}});
});
test("ARVI 4.7 opens the matching online station once even without the compact card button",()=>{
  const stub=`var w=e.data,S=e.compact,C=Ed(),Y=fF(S),J=S>=cu.dense;return a.a.createElement(HB.a,{})`;
  const render=new Function("e","Ed","Ag","rH","window","location",`
    const a={a:{createElement(){}}},HB={},cu={dense:2},fF=()=>0,
      r={useEffect:f=>f()},Yl=row=>row?.state==="Online";
    ${withDesktopAction(stub)}`);
  const calls=[];
  const win={parent:{postMessage(){}},questDesktopTarget:{ip:host,name:"SP06"}};
  const mount=(data,mobile=false)=>render({data:{state:"Online",...data},compact:2},
    ()=>({isMobile:mobile}),()=>({openDialog:x=>calls.push(x)}),x=>x,win,{origin:"https://example.test"});
  mount({...station,name:"SP07"});
  mount({...station,ip:"192.168.31.52"});
  mount({...station,state:"Offline"});
  mount(station,true);
  assert.deepEqual(calls,[]);
  mount(station);
  mount(station);
  assert.deepEqual(calls,[{state:"Online",...station}]);
  assert.equal(withDesktopAction("other version"),"other version");
});

test("ARVI opens the same-origin encrypted viewer without exposing options to HTTP",()=>{
  const stub='p(li("dist/noVNC/vnc.html",{queryParams:o}))';
  const open=new Function("window","location","e","o","p",withDesktopAction(stub));
  const result=[];
  const loc={hostname:"example.test",port:"",replace:url=>result.push(url)};
  for(const direct of [true,false]){
    open({questDesktopViewer:direct},loc,{data:{ip:host}},{test:"a +&?"},url=>result.push(url));
    const url=new URL(result.at(-1),"https://example.test");
    assert.equal(url.pathname,"/api/vr/sankt-poelten/proxy/content/79/dist/noVNC/vnc.html");
    assert.equal(url.search,"");
    const params=new URLSearchParams(url.hash.slice(1));
    assert.equal(params.get("path"),"api/vr/sankt-poelten/vnc?stationHost="+host);
    assert.equal(params.get("test"),"a +&?");
    assert.equal(params.get("encrypt"),"1");
    assert.equal(params.get("host"),loc.hostname);
  }
  assert.equal(result.length,2);
});
