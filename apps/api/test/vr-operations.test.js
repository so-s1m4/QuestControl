import test from "node:test";
import assert from "node:assert/strict";
import {PGlite} from "@electric-sql/pglite";
import {readFile} from "node:fs/promises";
import {registerOperations,hardwareStats,appendRows} from "../src/vr-operations.js";
import {sheetLaunches,sheetRecord} from "../src/vr-booking-sheets.js";

test("station samples distinguish sustained faults, offline time and charging",()=>{
  const samples=Array.from({length:14},(_,n)=>({at:n*60000,sample:[
    {name:"SP11",battery:n===13?100:90-n,busy:true,online:true,error:n<2||n===8?"121":null}
  ]}));
  assert.deepEqual(hardwareStats(samples),[{name:"SP11",errors:2,usage:100,drain:60}]);
});

test("VR shift distinguishes missing and appended launches and keeps a single payment",async()=>{
 const db=new PGlite(),id="10000000-0000-4000-8000-000000000001";
 try{
  await db.exec(`CREATE TABLE locations(id uuid PRIMARY KEY);CREATE TABLE users(id uuid PRIMARY KEY);
    INSERT INTO locations VALUES ('${id}');CREATE TABLE rooms(id uuid,location_id uuid,kind text);
    INSERT INTO rooms VALUES ('${id}','${id}','VR');
    CREATE TABLE sessions(id uuid,room_id uuid,status text,sheet_sync_payload jsonb,sheet_sync_status text)`);
  for(const name of ["018-vr-session-logs","086-vr-booking-launches"])
    await db.exec(await readFile(new URL("../../../infra/postgres/migrations/"+name+".sql",import.meta.url),"utf8"));
  const launch=async n=>db.exec(`INSERT INTO vr_booking_launches(nonce,location_id,booking_key,game_id,game_name,stations,mode,minutes,state,requested_at,external_session_id)
      VALUES(gen_random_uuid(),'${id}','ttg:club:visit','6','Worlds',ARRAY['SP06','SP07'],'paid',60,'ACCEPTED',now()-interval '${4-n} hours','${n}');
      INSERT INTO vr_session_logs(location_id,external_session_id,status,ended_at,duration_seconds,raw_start)
      VALUES('${id}','${n}','FINISHED',now(),1800,'{"groups":[{"stations":["SP06","SP07","SP08"]},{"stations":["SP07","SP08"]}]}')`);
  await launch(1);
  const routes={},app={get:(k,...args)=>routes[k.split("/").pop()]=args.at(-1),post:(k,...args)=>routes.append=args.at(-1)};
  const site={id,external_id:"club"},input={clubId:"club",bookingId:"visit"};
  let sync=0;
  registerOperations(app,{db,permit:()=>null,vrPoeltenLocation:async()=>site,fetchTimeToGrowBookings:async()=>[],audit:async()=>{},
    redis:{lrange:async()=>[]},syncStoredSessionToGoogleSheets:async()=>{sync++;return {ok:true,status:"SYNCED"}}});
  let response;
  const res={set(){return this},json(b){response=b},status(){return this},sendStatus(n){response=n}};
  await routes.shift({},res);
  assert.equal(response.tasks[0].count,1);
  const games=await sheetLaunches(db,site,input);
  assert.equal(games[0].stations.length,3);
  const stored=sheetRecord("club",{bookingId:"visit",players:3,price:40,total:60,onlineAmount:60,discountAmount:60},games);
  await db.query("INSERT INTO sessions VALUES($1,$1,'FINISHED',$2,'SYNCED')",[id,stored]);
  await routes.shift({},res);assert.deepEqual(response.tasks,[]);
  await launch(2);await routes.shift({},res);assert.equal(response.tasks[0].count,1);
  await routes.append({params:{id}},res);
  const updated=(await db.query("SELECT sheet_sync_payload FROM sessions")).rows[0].sheet_sync_payload;
  assert.equal(updated.extraRows[0].total,0);assert.equal(updated.extraRows[0].discountAmount,0);
  assert.deepEqual(updated.payload,stored.payload);
  assert.equal(appendRows(updated,await sheetLaunches(db,site,input)).extraRows.length,1);
  await routes.append({params:{id}},res);assert.equal(response,409);assert.equal(sync,1);
  await routes.stats({},res);assert.equal(response.games[0].paid,2);
 }finally{await db.close()}
});
