import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {normalizeBoard} from "../src/vr-board.js";
import {nativeCreate,launchGame} from "../src/vr-launch.js";
import {parseCommand,planCommand} from "../src/vr-commands.js";

const game={sid:6,name:"Sample",version:92,server_mode:1,min_players:2,max_players:6,
  prices:[{id:"trial"},{id:"license_ppm",value:{EN:"Per minute"}}],available_at:[10,12],
  languages:[{code:"DE",id:1},{code:"EN",id:2}],tutorial_id:"demo",
  custom_params:[{name:"[$TIMEQUEST]",type:"combobox",default:1,values:[{value:"1800"},{value:"3600"}]},
    {type:"checkbox",default:"checked"}]};
const rows=[10,12].map((sid,i)=>({sid,name:"SP0"+(6+i),state:"Online",ip:"192.168.31."+(50+i),is_license_valid:true}));
const board=(g=game,devices=rows)=>({...normalizeBoard(devices,[],[g]),launchGames:[g]});
const enabled={create:nativeCreate};
const cmd={confirmed:true,nonce:randomUUID(),action:"create",revision:board().catalog[0].launch.revision,
  game:"6",mode:"trial",minutes:60,language:"de",languages:{SP06:"en",SP07:"de"},stations:["SP07","SP06"]};
const plan=(fields={},b=board())=>planCommand(parseCommand({...cmd,...fields},enabled),b,enabled);
test("VRP GET uses ordered station IDs, explicit price, one-based duration and player overrides",async()=>{
  for(const mode of ["trial","paid"]){
    const target=plan({mode});
    let calls=0;
    await launchGame(target,{},"http://example.invalid:6101",async(url,opts)=>{
      calls++;
      assert.equal(opts.method,"GET");
      assert.equal(opts.redirect,"error");
      assert.equal(url.pathname,"/session/create");
      assert.deepEqual(Object.fromEntries(url.searchParams),{gsid:"6",gver:"92",tr:mode==="trial"?"1":"0",
        tp:mode==="trial"?"trial":"license_ppm",sl:"1",te:"0",pt:"0",cp:"2,1",ms:"12,10",tpc:"2",mls:"10-2"});
      return Response.json({success:true,response:"ok"});
    });
    assert.equal(calls,1);
  }
});
test("no paid fallback, no launch for invalid group, stale price, or busy stations",()=>{
  for(const args of [{mode:undefined},{mode:"included"},{confirmed:false},{minutes:55},{revision:undefined},
    {stations:["SP06"],languages:{SP06:"de"}},{languages:{SP06:"ru",SP07:"de"}}])assert.throws(()=>plan(args));
  for(const patch of [{hidden:true},{prices:[{id:"license_ppm"}]},{available_at:[10]},{version:93},
    {prices:[{id:"trial"},{id:"license_ppm",value:{EN:"Changed"}}]}])assert.throws(()=>plan({},board({...game,...patch})));
  for(const patch of [{session:"busy"},{is_license_valid:false},{state:"Offline"}])
    assert.throws(()=>plan({},board(game,[rows[0],{...rows[1],...patch}])));
});
test("only explicit acceptance succeeds and errors are never retried",async()=>{
  for(const value of [{},{success:false},{success:true,response:false}]){
    let calls=0;
    await assert.rejects(launchGame(plan(),{},"https://example.invalid",async()=>{calls++;return Response.json(value);}));
    assert.equal(calls,1);
  }
});
