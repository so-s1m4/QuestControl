import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {randomUUID} from "node:crypto";
import express from "express";
import {PGlite} from "@electric-sql/pglite";
import {citext} from "@electric-sql/pglite/contrib/citext";
import {pgcrypto} from "@electric-sql/pglite/contrib/pgcrypto";
import {registerExternalApi,desktopAllowed} from "../src/external-api.js";
import {krampusRoomId} from "../src/krampus-power.js";
import {desktopHost} from "../src/vr-desktop.js";
import {collections} from "../src/external-resources.js";

test("external API with the deployed schema and simulated hardware",async t=>{
  const db=new PGlite({extensions:{citext,pgcrypto}});
  t.after(()=>db.close());
  const sql=new URL("../../../infra/postgres/",import.meta.url);
  const load=path=>fs.readFileSync(new URL(path,sql),"utf8");
  await db.exec(load("init.sql"));
  for(const name of fs.readdirSync(new URL("migrations/",sql)).sort()){
    if(name.endsWith(".sql"))await db.exec(load("migrations/"+name));
  }
  // Legacy inventory movement table is initialized by server.js at startup.
  const source=fs.readFileSync(new URL("../src/server.js",import.meta.url),"utf8");
  await db.exec(source.match(/CREATE TABLE IF NOT EXISTS inventory_movements\([\s\S]+?\n\)/)[0]);
  const owner=randomUUID(),a=randomUUID(),b=randomUUID(),other=randomUUID(),cam=randomUUID();
  await db.exec(`
    INSERT INTO users(id,email,display_name,password_hash,role_id) SELECT '${owner}','a@b.c','Owner','SECRET',id FROM roles WHERE name='OWNER';
    INSERT INTO locations(id,name,external_id) VALUES('${a}','St. Pölten',repeat('a',26)),('${b}','Other',null);
    INSERT INTO rooms(id,location_id,name,kind,metadata) VALUES('${krampusRoomId}','${a}','Krampus','REAL','{"password":"SECRET"}'),
      ('${other}','${b}','Other','REAL','{}'),(gen_random_uuid(),'${a}','VR','VR','{}');
    INSERT INTO bookings(room_id,customer_name,starts_at,ends_at,players) VALUES('${krampusRoomId}','SECRET',now(),now()+interval '1 hour',2);
    INSERT INTO cameras(id,room_id,name,provider,stream_key) VALUES('${cam}','${krampusRoomId}','Entrance','RTSP','SECRET');
    INSERT INTO devices(room_id,name,type,config) VALUES('${krampusRoomId}','Pi','agent','{"access":"SECRET"}');
    INSERT INTO sessions(room_id,status,started_at) VALUES('${krampusRoomId}','RUNNING',now());
    INSERT INTO vr_session_logs(location_id,game_name,duration_seconds,status) VALUES('${a}','Demo',3600,'FINISHED');
    INSERT INTO krampus_sensor_state(session_id,measured_at,readings) SELECT id,now(),'{"game":1}' FROM sessions WHERE room_id='${krampusRoomId}';
  `);
  const app=express(),api=express.Router(),settings=express.Router(),auditLog=[],commands=[],saved=new Map();
  const redis={async lrange(){return [];},async set(k,v){if(saved.has(k))return null;saved.set(k,v);return "OK";},
    async setex(k,ttl,v){saved.set(k,v);},async getdel(k){const v=saved.get(k);saved.delete(k);return v;}};
  let stale=false;
  registerExternalApi({api,settings,db,redis,
    auth(req,res,next){
      if(!["OWNER","ADMIN"].includes(req.get("authorization")))return res.status(401).json({error:"UNAUTHORIZED"});
      req.user={role:req.get("authorization"),sub:owner};next();
    },
    async audit(req,...args){auditLog.push(args);},
    roomAgentRequest:async(id,event,payload)=>{
      commands.push({id,event,payload});
      return {success:true,result:{updatedAt:new Date().toISOString(),stale,values:{game:1,table0:0,table1:1,table2:0,table3:1,table4:0},password:"SECRET"}};
    },
    krampusCommands:["STATUS","LIGHT WHITE"],vrPoeltenLocationRecord:async()=>({id:a}),
    arviLogin:{current:async()=>({headers:{cookie:"SECRET"}})},
    vrBoard:async()=>({active:[],catalog:[],stations:[{name:"SP06",online:true,ip:"192.168.31.22",session:null,battery:75,error:null,frame:"SECRET"}]}),
    fetchTimeToGrowBookings:async()=>[{owner:{name:"SECRET"},externalId:null,productName:"VR",start:{time:"16:00",date:"2026-03-01"},end:{time:"17:00"},size:2,status:{id:"ok",name:"ok"},incomplete:false}],
    go2rtc:"http://example.test",request:async()=>new Response(new Uint8Array([255,216,255,217]))
  });
  app.use("/api/external/v1",api);
  app.use("/api/settings/external-api",express.json(),settings);
  const server=app.listen(0,"127.0.0.1");
  await new Promise(resolve=>server.once("listening",resolve));
  t.after(()=>server.close());
  async function call(path,token="",body,expected=200,nonce=randomUUID()){
    const admin=path.startsWith("@");
    const headers={authorization:admin?token:"Bearer "+token,"Content-Type":"application/json","Idempotency-Key":nonce};
    const url="http://127.0.0.1:"+server.address().port+"/api/"+(admin?"settings/external-api"+path.slice(1):"external/v1"+path);
    const res=await fetch(url,{headers,method:body==="delete"?"DELETE":body?"POST":"GET",body:body&&body!=="delete"?JSON.stringify(body):undefined});
    const result=await res.text();
    assert.equal(res.status,expected,path+" "+result.slice(0,200));
    if(res.status!==401)assert.match(res.headers.get("cache-control"),/no-store/);
    return result&&JSON.parse(result);
  }
  const request={name:"Test",days:7,locationIds:[a],scopes:["krampus:read"]};
  const issue=(overrides={})=>call("@","OWNER",{...request,...overrides},201);
  const data=await call("@","OWNER");
  const read=await issue();
  const all=await issue({scopes:data.scopes.map(item=>item.id)});
  const limited=await issue({locationIds:[b],scopes:all.key.scopes});
  await t.test("owner-only issuance and no recoverable secret",async()=>{
    await call("@","ADMIN",request,403);
    await call("@/openapi.json","ADMIN",null,403);
    await call("@",read.token,null,401);
    for(const bad of [{days:0},{scopes:["*"]},{locationIds:[]},{locationIds:[randomUUID()]}])
      await call("@","OWNER",{...request,...bad},400);
    const stored=(await db.query("SELECT * FROM external_api_keys")).rows;
    assert.ok(!JSON.stringify([stored,auditLog,await call("@","OWNER")]).includes(read.token));
    assert.deepEqual((await call("/me",read.token)).scopes,request.scopes);
    await call("/me?token="+read.token,"",null,401);
  });
  await t.test("protected OpenAPI matches the granted routes",async()=>{
    await call("/openapi.json","",null,401);
    const spec=await call("/openapi.json",read.token);
    assert.ok(spec.paths["/krampus/sensors"].get);
    assert.ok(!spec.paths["/krampus/command"]&&!spec.paths["/vr/desktop"]&&!spec.paths["/krampus/power"].post);
    const full=await call("@/openapi.json","OWNER");
    assert.deepEqual(full,await call("/openapi.json",all.token));
    assert.ok(full.paths["/vr/command"].post.requestBody.content["application/json"].schema.anyOf.every(x=>x.required.includes("confirmed")));
  });
  await t.test("every collection uses real SQL, scoped, paginated and projected",async()=>{
    for(const route of collections(db)){
      const list=await call(route.path,all.token);
      assert.ok(list.items.every(row=>row.location_id===a));
      if(route.scope!=="contacts:read")assert.ok(!JSON.stringify(list).includes("SECRET"));
    }
    assert.equal((await call("/vr/history",all.token)).items[0].duration_seconds,3600);
    const stats=await call("/statistics/players?from=2026-01-01T00:00:00Z&to=2026-02-01T00:00:00Z",all.token);
    assert.ok(Array.isArray(stats.items));
    await call("/vr/hardware",all.token);
    const first=await call("/rooms?limit=1",all.token),second=await call("/rooms?limit=1&offset=1",all.token);
    assert.equal(first.nextOffset,1);assert.equal(second.nextOffset,null);
    assert.notEqual(first.items[0].id,second.items[0].id);
    assert.equal((await call("/krampus/sensor-history",all.token)).items[0].after_value,1);
    await call("/rooms?locationId="+b,all.token,null,403);
    await call("/rooms?limit=10000",all.token,null,400);
    await call("/rooms",read.token,null,403);
    const ttg=await call("/time-to-grow/bookings?date=2026-03-01&locationId="+a,all.token);
    assert.ok(!JSON.stringify(ttg).includes("SECRET"));
  });
  await t.test("live values, stale readings, and strict room and camera ownership",async()=>{
    const s=await call("/krampus/sensors",read.token);
    assert.equal(s.artifacts.crystal,true);assert.equal(s.artifacts.book,false);
    assert.ok(!JSON.stringify(s).includes("SECRET"));
    stale=true;assert.deepEqual((await call("/krampus/sensors",read.token)).values,{});
    const count=commands.length;
    await call("/krampus/sensors",limited.token,null,404);
    await call("/rooms/"+other+"/command",all.token,{action:"start_game",confirmed:true},404);
    assert.equal(commands.length,count);
    await call("/cameras/"+cam+"/frame",limited.token,null,404);
    assert.match((await call("/cameras/"+cam+"/frame",all.token)).frame,/^data:image\/jpeg/);
  });
  await t.test("scopes, confirmation, allowlist and replay protection before dispatch",async()=>{
    const cmd={confirmed:true,command:"STATUS"},nonce=randomUUID(),path="/krampus/command";
    const count=commands.length;
    const generic=await issue({scopes:["rooms:control"]});
    await call("/rooms/"+krampusRoomId.toUpperCase()+"/command",generic.token,{action:"reset_room",confirmed:true},403);
    await call(path,read.token,cmd,403);
    await call(path,all.token,{...cmd,command:"UNKNOWN"},400);
    await call(path,all.token,{...cmd,confirmed:false},400);
    await call(path,all.token,{...cmd,roomId:other},400);
    await call(path,all.token,cmd,200,nonce);
    await call(path,all.token,cmd,409,nonce);
    assert.equal(commands.length,count+1);
    assert.deepEqual(commands.at(-1).payload,{operation:"command",command:"ADMIN STATUS"});
  });
  await t.test("desktop access is station-bound, single use and revocable",async()=>{
    const path="/vr/desktop",body={station:"SP06",confirmed:true};
    await call(path,read.token,body,403);
    await call(path,limited.token,body,404);
    await call(path,all.token,{...body,station:"192.168.31.22"},400);
    assert.ok(!JSON.stringify(await call("/vr/board",all.token)).match(/SECRET|192\.168/));
    const connect=ticket=>desktopHost({headers:{host:"a",origin:"https://a","sec-websocket-protocol":ticket}},null,redis,s=>s,g=>desktopAllowed(db,g));
    const {ticket}=await call(path,all.token,body);
    assert.equal(await connect(ticket),"192.168.31.22");
    assert.equal(await connect(ticket),null);
    const pending=await call(path,all.token,body);
    await call("@/"+all.key.id,"OWNER","delete",204);
    assert.equal(await connect(pending.ticket),null);
    await call("/me",all.token,null,401);
  });
  await t.test("expiration and deactivation invalidate access",async()=>{
    await db.query("UPDATE external_api_keys SET expires_at=now() WHERE id=$1",[limited.key.id]);
    await call("/me",limited.token,null,401);
    await db.query("UPDATE users SET is_active=false WHERE id=$1",[owner]);
    await call("/me",read.token,null,401);
    await call("@","OWNER",null,403);
  });
});
