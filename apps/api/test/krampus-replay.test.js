import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import sharp from "sharp";
import { PGlite } from "@electric-sql/pglite";
import { registerKrampusReplay, souvenir } from "../src/krampus-replay.js";
import { krampusRoomId } from "../src/krampus-power.js";

test("Krampus replay, scoped publication and removal of a spoiler-free result",async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const id=crypto.randomUUID(), other=crypto.randomUUID(), loc=crypto.randomUUID();
  await db.exec(`
    CREATE TABLE locations(id uuid PRIMARY KEY, timezone text);
    CREATE TABLE rooms(id uuid PRIMARY KEY, location_id uuid);
    CREATE TABLE bookings(id uuid PRIMARY KEY,room_id uuid,starts_at timestamptz,players int);
    CREATE TABLE sessions(id uuid PRIMARY KEY,room_id uuid,game_id uuid,status text,started_at timestamptz,ended_at timestamptz,
      remaining_seconds int,manual_player_count int,booking_id uuid);
    CREATE TABLE session_participants(session_id uuid);
    CREATE TABLE krampus_sensor_event(session_id uuid, measured_at timestamptz,key text,after_value jsonb);
    CREATE TABLE krampus_radio_action(session_id uuid, observed_at timestamptz,action text);
    CREATE TABLE krampus_radio_utterance(session_id uuid, received_at timestamptz,original text,corrected text);
    CREATE TABLE krampus_radio_draft(session_id uuid, started_at timestamptz,answer text,status text,puzzle text,guide_memory jsonb);
    CREATE TABLE audit_logs(entity_type text,entity_id text,action text,created_at timestamptz,after_state jsonb,id serial);
    INSERT INTO locations VALUES ('${loc}','Europe/Vienna');
    INSERT INTO rooms VALUES ('${krampusRoomId}','${loc}'),('${other}','${loc}');
    INSERT INTO bookings VALUES (gen_random_uuid(),'${krampusRoomId}','2026-01-01 23:00Z',5);
    INSERT INTO sessions VALUES ('${id}','${krampusRoomId}',null,'FINISHED','2026-01-01 23:10:00+00','2026-01-01 23:58:32.123456+00',3600,null),
      ('${other}','${other}',null,'FINISHED',now(),now(),3600,2);
    UPDATE sessions SET booking_id=(SELECT id FROM bookings) WHERE id='${id}';
    INSERT INTO krampus_radio_action VALUES ('${id}','2026-01-01 23:15Z','activatedMask');
    INSERT INTO krampus_sensor_event VALUES ('${id}','2026-01-01 23:15Z','mask','1');
    INSERT INTO krampus_radio_utterance VALUES ('${id}','2026-01-01 23:16Z','private question',null);
    INSERT INTO krampus_radio_draft VALUES ('${id}','2026-01-01 23:17Z','private answer','finished','mask',null),
      ('${id}','2026-01-01 23:18Z','repeat','finished','mask','{"repeatOf":"x"}'),
      ('${id}',null,'draft','draft','mask',null),('${id}','2026-01-01 23:19Z','interrupted','error','mask',null);
    INSERT INTO audit_logs(entity_type,entity_id,action,created_at,after_state) VALUES
      ('room','${krampusRoomId}','krampus.command','2026-01-01 23:35Z','{"command":"ADMIN DOOR OPEN"}'),
      ('room','${krampusRoomId}','krampus.command','2026-01-01 23:59Z','{"command":"ADMIN RESET"}');
  `);
  await db.exec(await readFile(new URL("../../../infra/postgres/migrations/093-krampus-souvenirs.sql",import.meta.url),"utf8"));
  const app=express(),audits=[];
  app.use(express.json());
  const root=await mkdtemp(join(tmpdir(),"krampus-clips-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  let permitted=true,cameraOK=true;
  registerKrampusReplay({app,db,recorder:{root},cameraAllowed:()=>cameraOK,
    auth:(req,res,next)=>{req.user={role:"OPERATOR"};next();},
    permit:()=> (req,res,next)=>next(),allowedRoom:()=>permitted,audit:(_, ...args)=>audits.push(args),
    encryptSetting:t=>Buffer.from(t),decryptSetting:t=>Buffer.from(t).toString()});
  const server=app.listen(0,"127.0.0.1");
  t.after(()=>server.close());
  await new Promise(resolve=>server.once("listening",resolve));
  const call=(path,body,method=body?"POST":"GET")=>fetch("http://127.0.0.1:"+server.address().port+path,
    {method,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const base="/krampus/sessions/"+id,share=base+"/souvenir",guest="/guest/krampus";
  assert.equal((await call("/krampus/sessions/"+other+"/replay")).status,404);
  permitted=false;
  assert.equal((await call(base+"/replay")).status,403);
  assert.equal((await call(share,{})).status,403);
  permitted=true;
  assert.deepEqual((await (await call("/krampus/history")).json()).map(s=>s.id),[id]);
  assert.equal((await (await call("/krampus/history")).json())[0].booking_time,"00:00");
  const replay=await (await call(base+"/replay")).json();
  assert.equal(replay.players,5);
  assert.equal(replay.hints,1);
  assert.deepEqual(replay.events.map(e=>e.kind),["game","stage","sensor","question","hint","repeat","interrupted","command","game"]);
  assert.equal(replay.events[2].readings.mask,1);
  assert.equal(replay.duration,2912);
  assert.equal(replay.day,"2026-01-02");
  await db.exec(`INSERT INTO audit_logs(entity_type,entity_id,action,created_at) VALUES
    ('session','${id}','krampus.hint.add','2026-01-01 23:24:00Z'),
    ('session','${id}','krampus.hint.subtract','2026-01-01 23:25:00Z'),
    ('session','${id}','krampus.hint.add','2026-01-01 23:58:32.123450Z'),
    ('session','${other}','krampus.hint.add','2026-01-01 23:26:00Z'),
    ('session','${id}','krampus.hint.add','2026-01-02 00:01:00Z')`);
  const marked=await (await call(base+"/replay")).json();
  assert.equal(marked.hints,2);
  assert.deepEqual(marked.events.filter(e=>["manualHint","hintCorrection"].includes(e.kind)).map(e=>[e.kind,e.at]),
    [["manualHint",840],["hintCorrection",900],["manualHint",2912]]);
  const input={team:"Team Test",escaped:true,players:4,hints:0,consent:true};
  const jpg=await sharp({create:{width:40,height:30,channels:3,background:"red"}}).jpeg().withMetadata().toBuffer();
  const photo="data:image/jpeg;base64,"+jpg.toString("base64");
  assert.equal((await call(share,{...input,consent:false})).status,400);
  assert.equal((await call(share,{...input,photo})).status,400);
  assert.equal((await call(share,{...input,photo:"data:image/jpeg;base64,xxx",photoConsent:true})).status,400);
  const post=()=>call(share,{...input,photo,photoConsent:true});
  const saved=await post();
  assert.equal(saved.status,201);
  const {token}=await saved.json();
  assert.equal((await post()).status,409);
  assert.equal((await (await call(base+"/replay")).json()).share.token,token);
  assert.equal((await call(guest,{token:id})).status,404);
  const response=await call(guest,{token});
  assert.match(response.headers.get("cache-control"),/no-store/);
  const {photo:picture,...result}=await response.json();
  assert.equal((await sharp(Buffer.from(picture.split(",")[1],"base64")).metadata()).exif,undefined);
  assert.deepEqual(result.milestones,[300]);
  assert.deepEqual(result.badges,["survivor","independent","fast"]);
  assert.equal(result.comparison,null);
  for(const secret of [id,token,"private","mask","ADMIN","readings"])assert.ok(!JSON.stringify(result).includes(secret));
  assert.ok(!JSON.stringify(audits).includes(token));
  await db.exec(`
    INSERT INTO sessions SELECT gen_random_uuid(),room_id,game_id,status,started_at-interval '2 days',
      ended_at-interval '2 days',remaining_seconds,manual_player_count FROM sessions, generate_series(1,5)
      WHERE id='${id}';
    INSERT INTO krampus_radio_action SELECT id,started_at+interval '7 minutes','activatedMask'
      FROM sessions WHERE id NOT IN ('${id}','${other}');
    INSERT INTO krampus_souvenirs(session_id,token_hash,encrypted_token,result)
      SELECT id,id::text,decode('00','hex'),'{"escaped":true,"duration":3150,"limit":3600}'::jsonb
      FROM sessions WHERE id NOT IN ('${id}','${other}');
  `);
  const compared=await (await call(base+"/replay")).json();
  assert.equal(compared.events[1].average,420);
  assert.equal(compared.events[1].interval,300);
  assert.deepEqual((await (await call(guest,{token})).json()).comparison,{total:5,percent:100});
  assert.equal((await call(share,{token},"DELETE")).status,204);
  assert.equal((await call(guest,{token})).status,404);
  const next=await (await post()).json();
  await db.exec("UPDATE krampus_souvenirs SET expires_at=now()");
  assert.equal((await call(guest,{token:next.token})).status,404);
  assert.equal((await post()).status,201);
  assert.equal((await call(share,{token},"DELETE")).status,409);
  await db.exec("UPDATE sessions SET status='RUNNING'");
  assert.equal((await db.query("SELECT * FROM krampus_souvenirs")).rows.length,0);
  assert.equal((await post()).status,404);

  await t.test("only consented, available clips from this game are shared, editable and revocable",async()=>{
    const camera=crypto.randomUUID(),second=Math.floor(Date.now()/1000)-110;
    await db.exec(`
      CREATE TABLE cameras(id uuid,name text,room_id uuid,stream_key text,provider text,archived_at timestamptz);
      INSERT INTO cameras VALUES ('${camera}','Krampus Door','${krampusRoomId}','door','RTSP',null);
      UPDATE sessions SET status='FINISHED',started_at=to_timestamp(${second-90}),
        ended_at=to_timestamp(${second+1}) WHERE id='${id}';
      INSERT INTO audit_logs(entity_type,entity_id,action,created_at)
        VALUES ('session','${id}','krampus.moment',to_timestamp(${second}));
    `);
    const dir=join(root,id,camera);
    await mkdir(dir,{recursive:true});
    for(const n of [second-1,second,second+1])await writeFile(join(dir,n+".ts"),"fixture");
    const clip={view:"door",second,from:second-1,to:second+1};
    const publishClips=(clips,videoConsent=true)=>call(share,{...input,clips,videoConsent});
    assert.equal((await publishClips([clip],false)).status,400);
    assert.equal((await publishClips([clip,clip])).status,400);
    assert.equal((await publishClips([{...clip,view:"unknown"}])).status,400);
    assert.equal((await publishClips([{...clip,from:second-41}])).status,400);
    for(const change of [{second:second-10},{to:second+2},{from:second-2},{view:"table"}])
      assert.equal((await publishClips([{...clip,...change}])).status,409);
    cameraOK=false;
    assert.equal((await publishClips([clip])).status,409);
    cameraOK=true;
    const saved=await publishClips([clip]);
    assert.equal(saved.status,201);
    const {token,version}=await saved.json();
    const read=async()=> (await call(guest,{token})).json();
    const page=await read();
    for(const secret of [camera,id,version,"_videos","door","second","stream_key"])
      assert.ok(!JSON.stringify(page).includes(secret));
    assert.equal(page.videos.length,1);
    const [{id:videoId,at,angle,duration}]=page.videos;
    assert.deepEqual([at,angle,duration],[90,1,2]);
    const request={token,id:videoId};
    assert.equal((await call(guest+"/video",{...request,from:second-1})).status,404);
    assert.equal((await call(guest+"/video",{...request,id:camera})).status,404);
    const patch=body=>call(share+"/videos",body,"PATCH");
    assert.equal((await patch({token,version})).status,400);
    assert.equal((await patch({token,version,clips:[clip]})).status,400);
    assert.equal((await patch({token,version,clips:[]})).status,200);
    assert.equal((await patch({token,version,clips:[clip],videoConsent:true})).status,409);
    assert.deepEqual((await read()).videos,[]);
    assert.equal((await call(guest+"/video",request)).status,404);
    assert.equal((await call(share,{token},"DELETE")).status,204);
    const legacy=await (await post()).json();
    assert.equal(legacy.version,null);
    const updated=await patch({token:legacy.token,version:null,clips:[clip],videoConsent:true});
    assert.equal(updated.status,200);
    const readLegacy=async()=> (await (await call(guest,{token:legacy.token})).json()).videos;
    assert.equal((await readLegacy()).length,1);
    await rm(join(dir,second+".ts"));
    assert.deepEqual(await readLegacy(),[]);
    assert.ok(!JSON.stringify(audits).includes(legacy.token));
  });
});
test("finishing a session does not imply a win",()=>{
  assert.deepEqual(souvenir({day:"2026-01-01",duration:20,limit:3600,events:[]},
    {team:"A",players:2,hints:0,escaped:false}).badges,["brave"]);
});
