import test from "node:test";
import assert from "node:assert/strict";
import {PGlite} from "@electric-sql/pglite";
import {activeSessions,cacheVrGames,vrGames,roomGame} from "../src/active-sessions.js";

test("room timer, pause, active-low table sensors and stale readings",()=>{
  const now=Date.now();
  const row={room_id:"k",started_at:new Date(now-1548000),remaining_seconds:3600,
    readings:{table0:0,table1:1,table2:0,table3:1,table4:0},measured_at:new Date(now)};
  assert.equal(roomGame(row,"k",now).remaining,2052);
  assert.equal(roomGame(row,"k",now).count,3);
  assert.deepEqual(roomGame(row,"k",now).artifacts,[true,false,true,false,true]);
  assert.equal(roomGame(row,"k",now+16000).artifacts,undefined);
  assert.equal(roomGame({...row,readings:{table1:0}},"k",now).artifacts,undefined);
  assert.equal(roomGame(row,"k",now+16000).count,undefined);
  assert.equal(roomGame({...row,status:"PAUSED"},"k",now).remaining,3600);
  assert.equal(roomGame({...row,readings:{table1:0}},"k",now).count,undefined);
  assert.equal(roomGame(row,"other",now).count,undefined);
});

test("VR feed omits private fields, ages timers and expires offline games",async()=>{
  let snapshot;
  await cacheVrGames({setex:(key,ttl,raw)=>{
    assert.equal(key,"vr-active:a");assert.equal(ttl,25);snapshot=JSON.parse(raw);
  }},"a",[{id:"1",host:"private",frame:"private",game:"Ocean",members:["SP11"],remaining:90,duration:20}]);
  assert.ok(!JSON.stringify(snapshot).includes("private"));
  const [game]=vrGames(snapshot,{id:"a"},snapshot.at+5000);
  assert.equal(game.remaining,85);
  assert.equal(game.total,110);
  assert.deepEqual(vrGames(snapshot,{id:"a"},snapshot.at+26000),[]);
});

test("only permitted live games, correct session history and empty state",async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(`
    CREATE TABLE locations(id text,name text);
    CREATE TABLE user_locations(user_id text,location_id text);
    CREATE TABLE rooms(id text,name text,location_id text);
    CREATE TABLE games(id text,name text);
    CREATE TABLE sessions(id text,room_id text,game_id text,status text,started_at timestamptz,remaining_seconds int);
    CREATE TABLE krampus_sensor_state(session_id text,readings jsonb,measured_at timestamptz);
    CREATE TABLE krampus_radio_action(session_id text,action text,observed_at timestamptz);
    INSERT INTO locations VALUES ('a','A'),('b','B');
    INSERT INTO user_locations VALUES ('operator','a');
    INSERT INTO rooms VALUES ('k','K','a'),('r','R','b');
    INSERT INTO sessions VALUES ('old','k',null,'FINISHED',now(),0),('live','k',null,'RUNNING',now(),3600),('remote','r',null,'PAUSED',now(),900);
    INSERT INTO krampus_radio_action VALUES ('old','pulledRope',now()),('live','activatedMask',now()-interval '2 minutes');
  `);
  const feed=activeSessions({db,krampusRoomId:"k",isOwner:req=>req.user.role==="OWNER",
    hasPermission:(user,p)=>user.permissions.includes(p),vrPoeltenLocation:async req=>req.user.role==="OWNER"?{id:"b"}:false,
    redis:{get:async()=>JSON.stringify({at:Date.now(),active:[{id:"vr",remaining:null,elapsed:30}]})}});
  const list=async(role,permissions=["sessions:read","local_sites:open"])=>{
    let result;
    await feed({user:{role,permissions,sub:"operator"}},{set(){},json:g=>result=g});
    return result;
  };
  assert.deepEqual((await list("OWNER")).map(g=>g.id).sort(),["live","remote","vr"]);
  const visible=await list("OPERATOR");
  assert.equal(visible.length,1);
  assert.equal(visible[0].action,"activatedMask");
  assert.deepEqual(await list("OPERATOR",[]),[]);
  assert.deepEqual(await list("CAMERA_VIEWER"),[]);
  await db.exec("UPDATE sessions SET status='FINISHED'");
  assert.deepEqual(await list("OPERATOR"),[]);
});

test("ARVI background monitor records elapsed time and publishes games without a board visit",async()=>{
  const {readFile}=await import("node:fs/promises");
  const {reconcileLaunch}=await import("../src/vr-bookings.js");
  const db=new PGlite();
  try{
    const id="00000000-0000-4000-8000-000000000001";
    await db.exec(`CREATE TABLE locations(id uuid PRIMARY KEY); CREATE TABLE users(id uuid PRIMARY KEY);
      INSERT INTO locations VALUES ('${id}')`);
    for(const file of ["018-vr-session-logs","086-vr-booking-launches"])
      await db.exec(await readFile(new URL("../../../infra/postgres/migrations/"+file+".sql",import.meta.url),"utf8"));
    const source=await readFile(new URL("../src/server.js",import.meta.url),"utf8");
    let feed;
    const redis={setex(key,ttl,value){assert.equal(key,"vr-active:"+id);feed=JSON.parse(value)}};
    const track=new Function("db","redis","cacheVrGames","reconcileLaunch",
      source.slice(source.indexOf("function vrResponseItems"),source.indexOf("let vrSessionMonitorBusy"))+";return trackVrSession;")(db,redis,cacheVrGames,reconcileLaunch);
    const refresh=flag=>track({vrSession:{locationId:id,userId:null}},"webadmin/v1/sessions",
      [{id:"1",game_name:"Sanctum",duration:122,paid_time:600,members:[{name:"SP07"}],is_terminated:flag}],true);
    for(const flag of [false,0,null]){
      await refresh(flag);
      assert.equal(feed.active[0].remaining,478);
      assert.deepEqual(feed.active[0].members,["SP07"]);
    }
    const logs=(await db.query("SELECT status,started_by,extract(epoch from now()-started_at)::int elapsed FROM vr_session_logs")).rows;
    assert.equal(logs.length,1);
    assert.equal(logs[0].status,"ACTIVE");
    assert.equal(logs[0].started_by,null);
    assert.ok(Math.abs(logs[0].elapsed-122)<5);
    await refresh(1);
    assert.deepEqual(feed.active,[]);
    assert.equal((await db.query("SELECT status FROM vr_session_logs")).rows[0].status,"FINISHED");
  }finally{await db.close()}
});
