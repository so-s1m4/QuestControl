import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { PGlite } from "@electric-sql/pglite";
import { krampusRoomId as room } from "../src/krampus-power.js";
import { registerKrampusBookings } from "../src/krampus-bookings.js";

test("Krampus start checks today's reservation, binds participants once and blocks stale choices", async t=>{
  const pg = new PGlite();
  t.after(()=>pg.close());
  const db = {
    async query(...args){const result=await pg.query(...args); return {...result,rowCount:result.rows.length};},
    async connect(){return db;}, release(){}
  };
  const [site,other,local,foreign,imported,game,person] = Array.from({length:7},()=>crypto.randomUUID());
  await pg.exec(`
    CREATE TABLE locations(id uuid,external_id text,timezone text);
    CREATE TABLE rooms(id uuid,location_id uuid);
    CREATE TABLE games(id uuid,room_id uuid,is_active boolean);
    CREATE TABLE sessions(id uuid DEFAULT gen_random_uuid(),booking_id uuid,room_id uuid,game_id uuid,status text,started_at timestamptz,remaining_seconds int);
    CREATE TABLE bookings(id uuid,room_id uuid,starts_at timestamptz,players int,customer_name text,external_source text,external_id text,game_id uuid);
    CREATE TABLE booking_participants(booking_id uuid,person_id uuid,participant_role text,category_at_booking text,age_band_at_booking text);
    CREATE TABLE session_participants(session_id uuid,person_id uuid,participant_role text,category_at_play text,age_band_at_play text);
    INSERT INTO locations VALUES ('${site}','club','Europe/Vienna');
    INSERT INTO rooms VALUES ('${room}','${site}'),('${other}','${site}');
    INSERT INTO games VALUES ('${game}','${room}',true);
    INSERT INTO bookings VALUES
      ('${local}','${room}',now(),3,'Local',null,null,'${game}'),
      ('${foreign}','${other}',now(),2,'Other room',null,null,null),
      (gen_random_uuid(),'${room}',now()-interval '1 day',1,'Yesterday',null,null,null),
      (gen_random_uuid(),'${room}',now(),2,'Old copy','TIME_TO_GROW','cancelled',null);
    INSERT INTO booking_participants VALUES ('${local}','${person}','PLAYER','ADULT','ADULT');
  `);
  const app=express();
  app.use(express.json());
  const {rows:[{time}]}=await db.query("SELECT to_char(now() AT TIME ZONE 'Europe/Vienna','HH24:MI') AS time");
  let include=false,down=false,allowed=true;
  const started=[];
  registerKrampusBookings({
    app, db, auth:(req,res,next)=>{req.user={role:"OPERATOR"};next();},
    permit:()=> (req,res,next)=>next(), allowedRoom:(_,id)=>allowed && id===room,
    fetchBookings:async (club,date)=>{
      assert.equal(club,"club");
      if(down)throw Error("offline");
      const b={canImport:true,start:{date,time},status:{id:"reserved"},productName:"Krampus House",size:5,owner:{name:"Test",phone:"private"}};
      return [
        {...b,externalId:"wrong",productName:"VR"},
        {...b,externalId:"cancelled",status:{id:"cancelled"}},
        ...(include?[{...b,externalId:"selected"}]:[])
      ];
    },
    importBooking:async (client,location,b,createSession)=>{
      assert.equal(createSession,false);
      assert.equal(location.id,site);
      assert.equal(b.externalId,"selected");
      const {rows:[booking]}=await client.query("INSERT INTO bookings VALUES ($1,$2,now(),5,'Test','TIME_TO_GROW',$3,$4) RETURNING *",[imported,room,b.externalId,game]);
      return {booking};
    },
    onStarted:(_,s)=>started.push(s.id)
  });
  const server=app.listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await once(server,"listening");
  const base="http://127.0.0.1:"+server.address().port+"/krampus/";
  const list=()=>fetch(base+"bookings").then(r=>r.json());
  const start=body=>fetch(base+"sessions",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({roomId:room,durationSeconds:3900,...body})});
  allowed=false;
  assert.equal((await start({bookingId:local})).status,403);
  allowed=true;
  assert.deepEqual((await list()).options,[{bookingId:local,time,players:3,name:"Local",suggested:true}]);
  include=true;
  const options=(await list()).options;
  assert.equal(options.length,2);
  assert(!options.some(b=>b.suggested));
  assert(!JSON.stringify(options).includes("private"));
  assert.equal((await start({})).status,400);
  assert.equal((await start({bookingId:local,withoutBooking:true})).status,400);
  assert.equal((await start({bookingId:foreign})).status,409);
  assert.equal((await start({externalBookingId:"wrong"})).status,409);
  include=false;
  assert.equal((await start({externalBookingId:"selected"})).status,409);
  down=true;
  assert.equal((await list()).unavailable,true);
  assert.equal((await start({externalBookingId:"selected"})).status,503);
  const localSession=await (await start({bookingId:local})).json();
  assert.equal(localSession.booking_id,local);
  assert.equal(localSession.remaining_seconds,3900);
  assert.equal(localSession.booking_time,time);
  assert.equal((await db.query("SELECT person_id FROM session_participants WHERE session_id=$1",[localSession.id])).rows[0].person_id,person);
  assert.equal((await start({withoutBooking:true})).status,409);
  await pg.exec("UPDATE sessions SET status='FINISHED'");
  assert.equal((await start({bookingId:local})).status,409);
  down=false;include=true;
  const remoteSession=await (await start({externalBookingId:"selected"})).json();
  assert.equal(remoteSession.booking_id,imported);
  assert.equal(remoteSession.game_id,game);
  assert.deepEqual((await list()).options,[]);
  assert.deepEqual(started,[localSession.id,remoteSession.id]);
  await pg.exec("UPDATE sessions SET status='FINISHED'");
  assert.equal((await (await start({withoutBooking:true})).json()).booking_id,null);
});
