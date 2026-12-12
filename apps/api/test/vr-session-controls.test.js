import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {normalizeBoard} from "../src/vr-board.js";
import {parseCommand,planCommand} from "../src/vr-commands.js";
import {sessionProfiles} from "../src/vr-session-controls.js";

const devices=[6,7,8,9].map(n=>({sid:n,name:"SP0"+n,state:"Online",ip:"192.168.31."+n,is_license_valid:true}));
const game={sid:12,name:"Test",min_players:1,max_players:3,allow_add_players:true,allow_remove_players:true,
  version:"1",server_mode:1,available_at:[6,7,8],languages:[{id:1,code:"de"}],custom_params:[],prices:[{id:"trial"}],session_time:3600};
const members=[{sid:6,is_server:true,game_sid:12},{sid:7,is_server:false,game_sid:12}];
const command=request=>({request,target:1,active:true});
const session={id:"visit",game_sid:12,members,stages:[{game_sid:12,commands:[
  {active:true,target:3,childs:[command("/addtime?value=5"),command("/addtime?value=-1")]},
  command("/pause"),{...command("/resume"),active:false}]}]};
const board=(changes={},options={})=>normalizeBoard(devices,[{...session,...changes}],[{...game,...options}]);
function plan(action,fields={},state=board()){
  const cmd=parseCommand({confirmed:true,nonce:randomUUID(),action,session:"visit",game:"12",members:["SP06","SP07"],...fields},sessionProfiles);
  return planCommand(cmd,state,sessionProfiles);
}

test("VRP server station and enabled stage actions are derived from fresh data",()=>{
  assert.deepEqual(plan("adjust",{delta:-1}),{stage:true,method:"GET",host:"192.168.31.6",path:"/webadmin/v1/gamecommand/addtime?value=-1"});
  assert.equal(plan("pause").path,"/webadmin/v1/gamecommand/pause");
  assert.throws(()=>plan("resume"));
  assert.throws(()=>plan("adjust",{delta:15}));
  assert.throws(()=>plan("adjust",{delta:5},board({stages:[]})));
  assert.throws(()=>plan("pause",{host:"192.168.31.7"}));
});
test("ARVI changes only one eligible station and protects the host and player limits",()=>{
  assert.equal(plan("join",{stations:["SP08"]}).path,"/session/joinsession?sid=visit&m=8");
  assert.equal(plan("leave",{stations:["SP07"]}).path,"/session/leave?sid=visit&m=7&ft=0");
  assert.throws(()=>plan("leave",{stations:["SP06"]}));
  assert.throws(()=>plan("leave",{stations:["SP07"]},board({},{min_players:2})));
  assert.throws(()=>plan("join",{stations:["SP08"]},board({},{max_players:2})));
  for(const stations of [["SP06"],["SP09"],["SP08","SP09"],[]])assert.throws(()=>plan("join",{stations}));
});
test("termination requires explicit confirmation and exactly the same live group",()=>{
  assert.equal(plan("terminate").path,"/session/terminate?sid=visit");
  for(const change of [{confirmed:false},{members:["SP06"]},{game:"other"},{session:"other"},{stations:["SP07"]}])
    assert.throws(()=>plan("terminate",change));
  assert.throws(()=>plan("terminate",{},board({is_terminated:true})));
  assert.throws(()=>plan("terminate",{},board({meta_session_id:"other"})));
});
