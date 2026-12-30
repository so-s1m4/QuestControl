import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdtemp, mkdir, writeFile, rm, readdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import express from "express";
import {PGlite} from "@electric-sql/pglite";
import {krampusRoomId} from "../src/krampus-power.js";
import {CameraFeed,captureArgs,markTime,matches,ranges,relayUrl,spans} from "../src/krampus-video/media.js";
import {MomentRecorder,cutoff,recentMarks,cameras,entities,cameraAuthorization} from "../src/krampus-video/recorder.js";
import {registerMomentRoutes} from "../src/krampus-video/routes.js";

async function folder(t){
  const root=await mkdtemp(join(tmpdir(),"krampus-test-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

test("Krampus saves exactly 40 seconds on each side and shares the overlap",async t=>{
  const dir=await folder(t);
  const feed=new CameraFeed(dir,"");
  const center=markTime(Date.now())-55;
  for(let n=center-42;n<center+50;n++){
    const file=join(dir,"buffer-"+n);
    await writeFile(file,"frame");
    feed.parts.set(n,file);
  }
  assert.equal(matches(center-41,[center]),false);
  assert.equal(matches(center+40,[center]),false);
  await feed.refresh([center],false);
  assert.deepEqual(await ranges(dir,0),[[center-40,center+40]]);
  await feed.refresh([center,center+8,center+8],false);
  assert.deepEqual(await ranges(dir,0),[[center-40,center+48]]);
  assert.equal((await readdir(dir)).filter(f=>f.endsWith(".ts")).length,88);
  assert.deepEqual(await ranges(dir,center+1),[[center+1,center+48]]);
  assert.deepEqual(spans([1,1,2,4,5,8]),[[1,3],[4,6],[8,9]]);
});

test("camera input uses relay keys only and never requests or outputs sound",()=>{
  const base="rtsp://go2rtc:8554";
  assert.equal(relayUrl(base,"door-main"),base+"/door-main");
  for(const key of ["..","../other","rtsp://bad","-i bad","door?src=other"])assert.throws(()=>relayUrl(base,key));
  const args=captureArgs(base+"/door");
  assert.ok(args.includes("-an"));
  assert.equal(args[args.indexOf("-allowed_media_types")+1],"video");
});

test("Krampus uses the private Home Assistant relay for its own location only",async()=>{
  assert.deepEqual(entities,{door:"camera.gitter",table:"camera.bear"});
  const query=async(sql,params)=>{
    assert.match(sql,/ha_camera_streams/);
    assert.deepEqual(params,[krampusRoomId]);
    return {rows:[{location_id:"site",encrypted_value:"sealed"}]};
  };
  const decode=token=>{assert.equal(token,"sealed");return {locationId:"site",secret:"fixture"};};
  assert.equal(await cameraAuthorization({query},decode),"Bearer fixture");
  await assert.rejects(cameraAuthorization({query},()=>({locationId:"elsewhere",secret:"fixture"})));
  await assert.rejects(cameraAuthorization({query:async()=>({rows:[]})},decode));
  const args=captureArgs(null);
  assert.equal(args[args.indexOf("-i")+1],"pipe:0");
  assert.ok(args.includes("-an") && args.includes("h264") && !args.includes("-rtsp_transport"));
});

test("only Krampus staff can mark the current game and read authorized, unexpired angles", async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const root=await folder(t);
  const game=randomUUID(),other=randomUUID(),door=randomUUID(),table=randomUUID(),user=randomUUID();
  await db.exec(`
    CREATE TABLE cameras(id uuid,name text,room_id uuid,stream_key text,provider text,archived_at timestamptz);
    CREATE TABLE sessions(id uuid,room_id uuid,started_at timestamptz,ended_at timestamptz,status text);
    CREATE TABLE krampus_radio_action(session_id uuid,observed_at timestamptz);
    CREATE TABLE krampus_sensor_event(session_id uuid,measured_at timestamptz,before_value jsonb);
    CREATE TABLE krampus_radio_utterance(session_id uuid,received_at timestamptz);
    CREATE TABLE krampus_radio_draft(session_id uuid,started_at timestamptz);
    CREATE TABLE audit_logs(actor_user_id uuid,action text,entity_type text,entity_id text,request_id uuid,created_at timestamptz DEFAULT now());
    INSERT INTO cameras VALUES ('${door}','Krampus Door','${krampusRoomId}','door','RTSP',null),
      ('${table}','Krampus Table','${krampusRoomId}','table','RTSP',null),
      (gen_random_uuid(),'Krampus Door','${other}','not-this','RTSP',null);
    INSERT INTO sessions VALUES ('${game}','${krampusRoomId}',now()-interval '65 seconds',null,'RUNNING'),
      ('${other}','${other}',now(),null,'RUNNING');
    INSERT INTO krampus_radio_action VALUES ('${game}',now()-interval '20 seconds'),('${other}',now());
    INSERT INTO krampus_sensor_event VALUES ('${game}',now()-interval '52 seconds',null),('${game}',now()-interval '30 seconds','0');
    INSERT INTO krampus_radio_draft VALUES ('${game}',null),('${game}',now()-interval '16 seconds');
    INSERT INTO krampus_radio_utterance VALUES ('${game}',now()-interval '18 seconds');
    INSERT INTO audit_logs(action,entity_type,entity_id,created_at) VALUES
      ('krampus.command','room','${krampusRoomId}',now()-interval '9 seconds'),
      ('krampus.command','room','${other}',now()-interval '8 seconds');
  `);
  assert.equal((await cameras(db)).door.id,door);
  const recorder=new MomentRecorder({db,root,enabled:true});
  const app=express();
  let role="OPERATOR",room=true;
  registerMomentRoutes({app,db,recorder,auth:(req,res,next)=>{req.user={sub:user,role};next();},
    permit:()=> (req,res,next)=>next(),allowedRoom:()=>room,cameraAllowed:(_,id)=>id===door,audit:()=>{}});
  const server=app.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>server.close());
  const call=(suffix="",method="GET",id=game)=>fetch("http://127.0.0.1:"+server.address().port+"/krampus/sessions/"+id+"/moments"+suffix,{method});
  assert.equal((await call("","POST",other)).status,404);
  assert.equal((await call("","POST")).status,503);
  room=false;
  assert.equal((await call()).status,403);
  room=true;
  role="CAMERA_GUEST";
  assert.equal((await call()).status,403);
  role="OPERATOR";
  recorder.game=game;
  recorder.feeds.set("door",{status:()=>({online:true,buffer:40})});
  const result=await call("","POST");
  assert.equal(result.status,202);
  const at=markTime((await result.json()).at);
  const session=(await db.query("SELECT * FROM sessions WHERE id=$1",[game])).rows[0];
  const marks=await recentMarks(db,session);
  assert.equal(marks.length,6);
  assert.ok(marks.includes(at));
  await db.exec("UPDATE sessions SET status='FINISHED',ended_at=now()");
  assert.equal((await call("","POST")).status,409);
  for(const id of [door,table]){
    const dir=join(root,game,id);
    await mkdir(dir,{recursive:true});
    for(const n of [at-1,at+1,cutoff()-1])await writeFile(join(dir,n+".ts"),"sample");
  }
  const response=await call();
  assert.match(response.headers.get("cache-control"),/no-store/);
  const data=await response.json();
  assert.deepEqual(data.door,[[at-1,at],[at+1,at+2]]);
  assert.deepEqual(data.table,[]);
  assert.equal((await call("/table?from="+(at-1)+"&to="+at)).status,403);
  assert.equal((await call("/door?from="+(at-1)+"&to="+(at+2))).status,404);
  assert.equal((await call("/door?from="+(at-1)+"&to="+(at+80))).status,400);
  assert.equal((await call("/outside?from=1&to=2")).status,404);
  recorder.feeds.clear();recorder.game=null;
  await recorder.cleanup();
  assert.equal((await readdir(join(root,game,door))).length,2);
  await db.exec("DELETE FROM sessions");
  await recorder.cleanup();
  assert.deepEqual(await readdir(root),[]);
});
