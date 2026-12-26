import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import express from "express";
import { registerSessionRecords, syncSessionReport } from "../src/session-records.js";

const uuid=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const user=uuid(1), site=uuid(2), room=uuid(3), game=uuid(4), item=uuid(5);
const club="00000000000000000000000001";
const record={
  roomId:room,gameId:game,game:"Game",players:4,startedAt:"2026-12-01T00:15",endedAt:"2026-12-01T03:30",
  price:20,total:75,onlineAmount:75,discountAmount:5,discountReason:"Winter",promoCode:"WIN",
  customer:"Team",phone:"+43",administrator:"Alex",comments:"Test",paymentStatus:"cash",
  deductions:[{itemId:item,quantity:2}],workTime:false,sync:false,lines:[],
};

async function setup(t) {
  const db=new PGlite();
  await db.exec(`
    CREATE TABLE users(id uuid PRIMARY KEY,display_name text);
    CREATE TABLE locations(id uuid PRIMARY KEY,external_id text,name text,timezone text);
    CREATE TABLE user_locations(user_id uuid,location_id uuid);
    CREATE TABLE app_settings(key text);
    CREATE TABLE rooms(id uuid PRIMARY KEY,location_id uuid,name text,kind text);
    CREATE TABLE games(id uuid PRIMARY KEY,room_id uuid,name text,is_active boolean);
    CREATE TABLE bookings(id uuid PRIMARY KEY,external_id text,customer_name text,customer_phone text,payment_status text,amount_cents integer,product_name text);
    CREATE TABLE sessions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),booking_id uuid,room_id uuid,game_id uuid,status text,
      started_at timestamptz,ended_at timestamptz,remaining_seconds integer,manual_player_count int,state jsonb NOT NULL DEFAULT '{}');
    CREATE TABLE booking_participants(booking_id uuid,person_id uuid,participant_role text,category_at_booking text,age_band_at_booking text);
    CREATE TABLE session_participants(session_id uuid,person_id uuid,participant_role text,category_at_play text,age_band_at_play text);
    CREATE TABLE people(id uuid,identity_type text);
    CREATE TABLE inventory_items(id uuid PRIMARY KEY,location_id uuid,name text,category text,game_id uuid,quantity numeric(12,2),is_active boolean,updated_by uuid,updated_at timestamptz);
    CREATE TABLE inventory_movements(item_id uuid,delta numeric,quantity_after numeric,reason text,created_by uuid);
    CREATE TABLE vr_booking_launches(nonce text,location_id uuid,booking_key text,game_name text,stations text[],minutes int,requested_at timestamptz,external_session_id text,state text);
    CREATE TABLE vr_session_logs(location_id uuid,external_session_id text,raw_start jsonb,duration_seconds int,ended_at timestamptz,started_at timestamptz);
    INSERT INTO users VALUES('${user}','Alex');
    INSERT INTO locations VALUES('${site}','${club}','Test','Europe/Vienna');
    INSERT INTO rooms VALUES('${room}','${site}','VR','VR');
    INSERT INTO games VALUES('${game}','${room}','Game',true);
    INSERT INTO inventory_items VALUES('${item}','${site}','Winter','магниты','${game}',10,true);
    INSERT INTO sessions(room_id,status) VALUES('${room}','RUNNING');
  `);
  for(const name of ["022-work-time-entries","027-session-sheet-sync","028-session-record-rollbacks","041-session-work-time"])
    await db.exec(await readFile(new URL("../../../infra/postgres/migrations/"+name+".sql",import.meta.url),"utf8"));
  const app=express();
  app.use(express.json());
  const auth=(req,res,next)=>{req.user={sub:user,role:"OWNER"};next();};
  const permit=()=> (req,res,next)=>next();
  const pool={query:db.query.bind(db),connect:async()=>({query:db.query.bind(db),release:()=>{}})};
  const audits=[];
  registerSessionRecords(app,{
    db:pool,auth,permit,locationAllowed:async(req,id)=>id===site,audit:(...args)=>audits.push(args),sendTelegramImportantLog:()=>{},
    fetchTimeToGrowBookings:async()=>[{externalId:"abc",canImport:true}],
    importTimeToGrowBooking:async()=>({booking:{id:uuid(9)}}),
    syncStoredSessionToGoogleSheets:async id=>{
      await db.query("UPDATE sessions SET sheet_sync_status='SYNCED' WHERE id=$1",[id]);
      return {status:"SYNCED"};
    },
  });
  const code=await readFile(new URL("../src/server.js",import.meta.url),"utf8");
  for (const route of ['/sessions','/statistics/players']){
    const start=code.indexOf('app.get("'+route+'"');
    const body=code.slice(start,code.indexOf("\n});",start)+4);
    const {z}=await import("zod");
    const api={get:(path,_auth,_permit,handler)=>app.get(path,auth,(req,res,next)=>handler(req,res).catch(next))};
    new Function("app","auth","permit","db","z","isOwner","locationAllowed",body)(api,auth,permit,pool,z,()=>true,()=>true);
  }
  app.use((err,req,res,next)=>res.status(err.name==="ZodError"?400:500).json({error:err.message}));
  const server=app.listen(0,"127.0.0.1");
  await new Promise(resolve=>server.once("listening",resolve));
  t.after(async()=>{server.close();await db.close();});
  const call=async(path,body,status=200)=>{
    const response=await fetch("http://127.0.0.1:"+server.address().port+path,{
      method:body?(path==="/session-records"?"POST":"PUT"):"GET",body:JSON.stringify(body),headers:{"Content-Type":"application/json"}});
    const result=await response.json();
    assert.equal(response.status,status,JSON.stringify(result));return result;
  };
  return {db,call,audits,pool};
}

test("record a past visit, edit all fields, reject stale writes and roll back insufficient stock",async t=>{
  const {db,call,audits}=await setup(t);
  const {id}=await call("/session-records",record,201);
  const read=()=>call("/session-records/options?sessionId="+id);
  const initial=await read();
  assert.equal(initial.session.start,record.startedAt);
  assert.equal(initial.session.players,4);
  assert.equal(Number(initial.stock[0].quantity),8);
  assert.equal(initial.session.work_time,false);
  assert.equal(initial.session.sheet_sync_payload,null);
  const change={...record,revision:initial.session.revision,players:6,price:30,total:180,phone:"123",gameId:null,game:"Other",
    comments:"Changed",startedAt:"2026-12-02T00:30",endedAt:"2026-12-02T01:30",deductions:[{itemId:item,quantity:1}]};
  const path="/session-records/"+id;
  await call(path,change);
  const edited=await read();
  assert.equal(edited.session.record.comments,"Changed");
  assert.equal(edited.session.record.total,180);
  assert.equal(Number(edited.stock[0].quantity),9);
  assert.equal(edited.stock[0].deducted,1);
  assert.equal((await call(path,change,409)).error,"SESSION_CHANGED");
  const tooMany={...change,revision:edited.session.revision,players:20,deductions:[{itemId:item,quantity:11}]};
  assert.equal((await call(path,tooMany,409)).error,"INSUFFICIENT_STOCK");
  const query="?from=2026-12-02&to=2026-12-02";
  const list=await call("/sessions"+query);
  assert.equal(list.length,1);
  assert.equal(list[0].player_count,6);
  assert.equal(list[0].game_name,"Other");
  const stats=await call("/statistics/players"+query);
  assert.equal(stats.summary.player_plays,6);
  assert.equal(stats.summary.anonymous_player_plays,6);
  assert.equal(stats.byGame[0].game,"Other");
  assert.equal((await db.query("SELECT * FROM sessions WHERE status='RUNNING'")).rows.length,1);
  assert.equal(audits.length,2);
  await call(path,{...change,revision:edited.session.revision,deductions:[]});
  assert.equal(Number((await read()).stock[0].quantity),10);
  await call("/session-records",{...record,deductions:[...record.deductions,...record.deductions]},400);
});

test("booking prices and promo details survive recording, reopening and clearing a discount",async t=>{
  const {db,call}=await setup(t);
  await db.query("INSERT INTO bookings(id,external_id,amount_cents) VALUES($1,'abc',7500)",[uuid(9)]);
  const source={clubId:club,date:"2026-12-01",bookingId:"abc",launchIds:[]};
  const pricing={price:25.5,discountAmount:12.5,discountReason:"Birthday",promoCode:"P25",total:89.5,onlineAmount:22};
  const draft={...record,...pricing,sync:true};
  const {id}=await call("/session-records",{...draft,source},201);
  const read=async()=> (await call("/session-records/options?sessionId="+id)).session;
  const check=(session,expected)=>{
    assert.equal(session.amount_cents,7500);
    for(const [key,value] of Object.entries(expected)){
      assert.equal(session.record[key],value,key);
      assert.equal(session.sheet_sync_payload.payload[key],value,key);
    }
  };
  const initial=await read();
  check(initial,pricing);
  const cleared={...pricing,discountAmount:0,discountReason:"",promoCode:"",total:102};
  await call("/session-records/"+id,{...draft,...cleared,revision:initial.revision});
  check(await read(),cleared);
});

test("booking edits keep a single visit, stable Sheets IDs, linked hours and protected manual shifts",async t=>{
  const {db,call}=await setup(t);
  await db.query("INSERT INTO bookings(id,external_id) VALUES($1,'abc')",[uuid(9)]);
  const source={clubId:club,date:"2026-12-01",bookingId:"abc",launchIds:[]};
  const one={...record,startTime:"00:15",durationMinutes:60};
  const two={...one,game:"Second",total:0,onlineAmount:0};
  const draft={...record,workTime:true,sync:true,lines:[one,two]};
  const {id}=await call("/session-records",{...draft,source},201);
  await call("/session-records",{...draft,source},409);
  const read=async()=> (await call("/session-records/options?sessionId="+id)).session;
  const initial=await read();
  assert.equal(initial.sheet_sync_payload.payload.bookingId,"abc");
  assert.equal(initial.work_time,true);
  const path="/session-records/"+id;
  await call(path,{...draft,revision:initial.revision,startedAt:"2026-12-01T00:30",lines:[one,{...two,game:"Edited"}]});
  const edited=await read();
  assert.equal(edited.sheet_sync_payload.extraRows[0].game,"Edited");
  assert.equal(edited.sheet_sync_payload.previous.extraRows[0].game,"Second");
  assert.equal(edited.sheet_sync_payload.extraRows[0].sessionId,initial.sheet_sync_payload.extraRows[0].sessionId);
  const hours=async()=> (await db.query("SELECT arrived_at FROM work_time_entries")).rows;
  assert.equal((await hours())[0].arrived_at.toISOString(),"2026-11-30T23:00:00.000Z");
  await db.query("UPDATE work_time_entries SET arrived_at=arrived_at-interval '15 minutes'");
  await call(path,{...draft,revision:edited.revision});
  assert.equal((await hours()).length,1);
  assert.equal((await hours())[0].arrived_at.toISOString(),"2026-11-30T22:45:00.000Z");
  assert.equal((await db.query("SELECT * FROM inventory_movements")).rows.length,1);
});

test("failed Sheets corrections are retryable without repeating a successful rollback or cash entry",async t=>{
  const {db,pool,call}=await setup(t);
  const {id}=await call("/session-records",{...record,sync:true},201);
  const read=async()=> (await call("/session-records/options?sessionId="+id)).session;
  const before=await read();
  const original=before.sheet_sync_payload.payload;
  const rows=new Map([[original.sessionId,original]]);
  const operations=[];
  let offline=true;
  const send=async (clubId,row)=>{
    assert.equal(clubId,club);
    operations.push([row.type,row.total]);
    if(row.type==="session.rolled_back"){
      assert.equal(row.date,record.startedAt.slice(0,10));
      assert.ok(rows.delete(row.sessionId));
      return {configured:true,ok:true,removed:true};
    }
    if(offline) throw Error("offline");
    if(!rows.has(row.sessionId)) rows.set(row.sessionId,row);
    return {configured:true,ok:true};
  };
  await call("/session-records/"+id,{...record,total:82,onlineAmount:82,revision:before.revision});
  await assert.rejects(syncSessionReport(pool,id,send),/offline/);
  const failed=await read();
  assert.equal(failed.sheet_sync_status,"FAILED");
  assert.equal(failed.sheet_sync_payload.previous,undefined);
  assert.equal(failed.record.total,82);
  offline=false;
  await syncSessionReport(pool,id,send);
  assert.equal((await read()).sheet_sync_status,"SYNCED");
  assert.deepEqual(operations,[["session.rolled_back",75],["session.recorded",82],["session.recorded",82]]);
  assert.equal(rows.size,1);
  assert.equal(rows.get(id).total,82);
  const current=await read();
  await call("/session-records/"+id,{...record,total:99,revision:current.revision});
  await assert.rejects(syncSessionReport(pool,id,async()=>{throw Error("unavailable");}),/unavailable/);
  assert.equal((await read()).sheet_sync_payload.previous.payload.total,82);
  assert.equal((await db.query("SELECT count(*)::int n FROM inventory_movements")).rows[0].n,1);
});
