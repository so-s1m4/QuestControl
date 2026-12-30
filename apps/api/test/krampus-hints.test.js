import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import express from "express";
import { registerKrampusHints, hintTotal } from "../src/krampus-hints.js";
import { krampusRoomId } from "../src/krampus-power.js";
import { recentMarks } from "../src/krampus-video/recorder.js";
import { markTime, matches } from "../src/krampus-video/media.js";

test("Krampus +/- persists per game, rejects stale taps and marks video only for additions",async t=>{
  const pg=new PGlite();
  t.after(()=>pg.close());
  const db={query:(...args)=>pg.query(...args),connect:async()=>db,release(){}};
  const [id,other,actor]=Array.from({length:3},()=>randomUUID());
  await pg.exec(`
    CREATE TABLE sessions(id uuid,room_id uuid,started_at timestamptz,ended_at timestamptz,status text);
    CREATE TABLE krampus_radio_draft(session_id uuid,started_at timestamptz,status text,puzzle text,guide_memory jsonb);
    CREATE TABLE audit_logs(actor_user_id uuid,action text,entity_type text,entity_id text,request_id uuid,
      before_state jsonb,after_state jsonb,created_at timestamptz DEFAULT now());
    CREATE TABLE krampus_radio_action(session_id uuid,observed_at timestamptz);
    CREATE TABLE krampus_sensor_event(session_id uuid,measured_at timestamptz,before_value jsonb);
    CREATE TABLE krampus_radio_utterance(session_id uuid,received_at timestamptz);
    INSERT INTO sessions VALUES ('${id}','${krampusRoomId}',now()-interval '10 minutes',null,'RUNNING'),
      ('${other}',gen_random_uuid(),now(),null,'RUNNING');
    INSERT INTO krampus_radio_draft VALUES
      ('${id}',now()-interval '5 minutes','finished','mask',null),
      ('${id}',now()-interval '4 minutes','finished','mask','{"repeatOf":"x"}'),
      ('${id}',now()-interval '3 minutes','error','mask',null),
      ('${id}',now()-interval '2 minutes','finished',null,null);
  `);
  const game=(await db.query("SELECT * FROM sessions WHERE id=$1",[id])).rows[0];
  const count=async()=>(await db.query(`SELECT ${hintTotal} AS n FROM sessions s WHERE id=$1`,[id])).rows[0].n;
  const app=express();
  app.use(express.json());
  let permitted=true,role="OPERATOR",enabled=true;
  registerKrampusHints({app,db,auth:(req,res,next)=>{req.user={sub:actor,role};next()},
    permit:()=> (req,res,next)=>next(),allowedRoom:()=>permitted,
    recorder:{status:()=>({enabled,door:{online:true},table:{online:false}})}});
  const server=app.listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await once(server,"listening");
  const post=(delta,expected,requestId=randomUUID(),session=id)=>
    fetch("http://127.0.0.1:"+server.address().port+"/krampus/sessions/"+session+"/hints",
      {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({delta,expected,requestId})});
  assert.equal(await count(),1);
  permitted=false;
  assert.equal((await post(1,1)).status,403);
  permitted=true;role="CAMERA_GUEST";
  assert.equal((await post(1,1)).status,403);
  role="OPERATOR";
  assert.equal((await post(1,0,randomUUID(),other)).status,409);
  assert.equal((await post(3,1)).status,400);
  const key=randomUUID();
  const added=await (await post(1,1,key)).json();
  assert.equal(added.hints,2);
  assert.equal(added.cameras,1);
  assert.equal((await (await post(1,1,key)).json()).at,added.at);
  assert.equal((await post(1,1)).status,409);
  assert.equal(await count(),2);
  assert.equal((await (await post(-1,2)).json()).hints,1);
  assert.equal((await (await post(-1,1)).json()).hints,0);
  assert.equal((await post(-1,0)).status,409);
  assert.equal(await count(),0);
  // Separate the timestamps so same-second deduplication cannot mask an extra clip.
  await pg.exec("UPDATE audit_logs SET created_at=now()-interval '55 seconds' WHERE action='krampus.hint.subtract'");
  const marks=await recentMarks(db,game),at=markTime(added.at);
  assert.deepEqual(marks,[at]);
  assert(matches(at-40,marks) && matches(at+39,marks) && !matches(at+40,marks));
  enabled=false;
  assert.equal((await (await post(1,0)).json()).cameras,0);
  assert.equal(await count(),1);
  for(const status of ["PAUSED","FINISHED","CANCELLED"]){
    await db.query("UPDATE sessions SET status=$1 WHERE id=$2",[status,id]);
    assert.equal((await post(1,1)).status,409);
  }
  assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_logs")).rows[0].n,4);
});
