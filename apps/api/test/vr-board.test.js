import test from "node:test";
import assert from "node:assert/strict";
import {createBoard, normalizeBoard} from "../src/vr-board.js";
import {profiles,parseCommand,planCommand} from "../src/vr-commands.js";

const rows=Array.from({length:8},(_,i)=>({sid:i+1,name:"SP"+String(i+6).padStart(2,"0"),ip:"192.168.31."+(50+i),online:true}));
const games=[{sid:22,title:"Example"}];
const session={id:71,game_sid:22,host_ip:rows[1].ip,members:[{instance:rows[1]},3],duration:300,paid_time:900};
const board=()=>normalizeBoard({response:{items:rows}},{data:[session]},games);
test("maps 8 stations, timer, membership and ignores terminated games",()=>{
  const b=board();
  assert.equal(b.stations.length,8);
  assert.deepEqual(b.active[0].members,["SP07","SP08"]);
  assert.equal(b.active[0].remaining,600);
  assert.equal(b.stations[1].session,"Example");
  assert.equal(normalizeBoard(rows,[{...session,is_terminated:true}],games).active.length,0);
});
test("unknown telemetry stays unknown, online and error can coexist",()=>{
  const b=normalizeBoard([...rows,{name:"other"}],[],games,[{ip:rows[0].ip,hmd:{battery:0},steamvr:{error:215}}]);
  assert.equal(b.stations[0].battery,0);
  assert.equal(b.stations[0].online,true);
  assert.equal(b.stations[0].error,"SteamVR · 215");
  assert.equal(b.stations[1].battery,null);
});
test("unexpected sessions cannot make occupied stations appear free",()=>{
  for(const s of [{},[{members:[999]}], [null]])assert.throws(()=>normalizeBoard(rows,s,games),/FORMAT/);
});
test("previews opt in, only two in flight, no IPs in public board",async()=>{
  let active=0,peak=0,calls=0;
  const data={instances:rows,sessions:[session],games};
  const get=async(url,options)=>{
    assert.equal(options.redirect,"error");
    assert.equal(options.method,undefined);
    return Response.json(data[url.pathname.split("/").pop()]);
  };
  const load=createBoard({deviceUrl:"https://stub.invalid",get,readFrame:async()=>{
    peak=Math.max(peak,++active);calls++;await new Promise(r=>setImmediate(r));active--;return "frame";
  }});
  const owner={};
  await load({},false,owner);
  assert.equal(calls,0);
  const b=await load({},true,owner);
  assert.equal(calls,8);assert.equal(peak,2);
  assert.ok(!JSON.stringify(b).includes("192.168."));
});
test("expired ARVI login is separate from QC login",async()=>{
  const load=createBoard({deviceUrl:"https://stub.invalid",get:async()=>new Response(null,{status:401})});
  await assert.rejects(load({},false,{}),/LOGIN/);
});
const configs=profiles(JSON.stringify({
  create:{method:"POST",fields:{game:"g",stations:"m",seconds:"time",language:"lang"}},
  terminate:{method:"GET",fields:{session:"sid"}},
  join:{method:"POST",fields:{session:"sid",stations:"m"}},
  changepaidtime:{method:"POST",fields:{session:"sid",seconds:"time"}}
}));
const input={action:"create",confirmed:true,nonce:crypto.randomUUID(),game:"22",minutes:60,language:"de",stations:["SP06"]};
const plan=(fields,b=board())=>planCommand(parseCommand({...input,...fields},configs),b,configs);
test("disabled by default, unknown operations, injected hosts and unconfirmed commands blocked",()=>{
  assert.deepEqual(profiles("oops"),{});
  assert.deepEqual(profiles('{"create":{"method":"POST","fields":{}}}'),{});
  assert.throws(()=>parseCommand(input,profiles()),/INVALID/);
  for(const bad of [{action:"reboot"},{host:"example"},{confirmed:false},{minutes:0}])assert.throws(()=>plan(bad),/INVALID/);
});
test("create validates station, game and duration against a fresh snapshot",()=>{
  assert.equal(plan({}).path,"/session/create?g=22&m=1&lang=de&time=3600");
  for(const stations of [["SP07"],["SP06","SP06"],[]])assert.throws(()=>plan({stations}),/CHANGED/);
  for(const attr of [{error:"SteamVR"},{online:null},{ip:null}]) {
    const b=board();Object.assign(b.stations[0],attr);
    assert.throws(()=>plan({},b),/CHANGED/);
  }
  assert.throws(()=>plan({game:"23"}),/INVALID/);
});
test("management targets the current host and exact membership only",()=>{
  const edit={session:"71",action:"terminate",stations:[],members:["SP07","SP08"]};
  assert.equal(plan(edit).host,rows[1].ip);
  assert.equal(plan({...edit,action:"join",stations:["SP06"]}).path,"/session/join?sid=71&m=1");
  assert.equal(plan({...edit,action:"changepaidtime"}).path,"/session/changepaidtime?sid=71&time=3600");
  assert.throws(()=>plan({...edit,members:["SP08"]}),/CHANGED/);
  assert.throws(()=>plan({...edit,session:"72"}),/CHANGED/);
});
test("ambiguous addresses or termination state fail closed",()=>{
  const b=board();
  b.stations[1].ip=b.stations[0].ip;
  assert.throws(()=>plan({},b),/CHANGED/);
  assert.throws(()=>normalizeBoard(rows,[{...session,is_terminated:"false"}],games),/FORMAT/);
});
const extended=profiles(JSON.stringify({
  create:{method:"POST",fields:{...configs.create.fields,mode:"kind",languages:"langs"},modes:{paid:"1",trial:"0"}},
  join:{method:"POST",fields:{...configs.join.fields,languages:"langs"}}
}));
test("paid and trial are explicit and use the exact SID order for languages",()=>{
  for(const mode of ["paid","trial"]){
    const command=parseCommand({...input,mode,stations:["SP09","SP06"],languages:{SP06:"en",SP09:"ru"}},extended);
    const query=new URL(planCommand(command,board(),extended).path,"http://test.invalid").searchParams;
    assert.equal(query.get("kind"),mode==="paid"?"1":"0");
    assert.equal(query.get("m"),"4,1");
    assert.equal(query.get("langs"),"ru,en");
  }
  const join=parseCommand({...input,session:"71",members:["SP07","SP08"],action:"join",languages:{SP06:"en"}},extended);
  assert.equal(planCommand(join,board(),extended).path,"/session/join?sid=71&m=1&langs=en");
});
test("no silent fallback to a paid game or a different language",()=>{
  for(const changes of [{},{mode:"trial"},{languages:{SP06:"de"}},{mode:"paid",languages:{SP09:"en"}},
    {mode:"trial",languages:{SP06:"fr"}},{mode:"paid",languages:{SP06:"de",SP07:"de"}}])
    assert.throws(()=>parseCommand({...input,...changes},extended),/INVALID/);
  assert.throws(()=>parseCommand({...input,mode:"trial"},configs),/INVALID/);
  assert.deepEqual(profiles(JSON.stringify({create:{...extended.create,modes:{paid:"1",trial:"1"}}})),{});
});
test("configured locale codes are translated for the default and each selected station",()=>{
  const config=profiles(JSON.stringify({create:{...extended.create,codes:{de:"DE",uk:"UKR"}}}));
  const body={...input,mode:"trial",languages:{SP06:"uk"}};
  const query=new URL(planCommand(parseCommand(body,config),board(),config).path,"http://test.invalid").searchParams;
  assert.equal(query.get("langs"),"UKR");
  assert.equal(query.get("lang"),"DE");
  assert.throws(()=>parseCommand({...body,language:"fr"},config),/INVALID/);
});
test("VRP station and headset report independent health",()=>{
  const hardware={vr:[{type:"Controller"},{type:"HMD",state:"Error",error_code:215,is_provides_battery_status:false,battery_percentage:0}]};
  const items=rows.map(({online,...r})=>({...r,state:"Online",hardware}));
  items[1].hardware={vr:[{type:"HMD",state:"Connected",is_provides_battery_status:true,battery_percentage:55}]};
  items[2].state="Offline";
  const {stations}=normalizeBoard(items,[],games);
  assert.equal(stations[0].online,true);
  assert.equal(stations[0].error,"SteamVR · 215");
  assert.equal(stations[0].battery,null);
  assert.equal(stations[1].battery,55);
  assert.equal(stations[2].online,false);
});
