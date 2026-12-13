import {coach} from "../src/krampus-coach.js";
import {liveDialogue} from "../src/krampus-conversation.js";
import voiceProfile from "../src/krampus-voice.json" with {type:"json"};
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import express from "express";
import { PGlite } from "@electric-sql/pglite";
import { Server } from "socket.io";
import { attachRadio } from "../../../agents/room-agent/src/krampus-radio.js";
import {io as connectRadio} from "socket.io-client";
import { registerRadio,classify,heardCeilingStars } from "../src/krampus-radio.js";
import { prepareRadioTopics,isFollowUp } from "../src/krampus-dialogue.js";

test("one approved recording survives duplicate delivery, expiry, stage and game changes",async t=>{
  const pg=new PGlite();t.after(()=>pg.close());
  const [loc,room,game,session]=Array.from({length:4},()=>crypto.randomUUID());
  await pg.exec(`
    CREATE TABLE locations(id uuid PRIMARY KEY);CREATE TABLE rooms(id uuid PRIMARY KEY,location_id uuid,name text);
    CREATE TABLE games(id uuid PRIMARY KEY,room_id uuid);CREATE TABLE sessions(id uuid PRIMARY KEY,game_id uuid,room_id uuid,status text,started_at timestamptz DEFAULT now(),remaining_seconds integer DEFAULT 3600);
    CREATE TABLE devices(id uuid,room_id uuid,agent_id text,last_seen timestamptz);
    INSERT INTO locations VALUES('${loc}');INSERT INTO rooms VALUES('${room}','${loc}','Krampus House');
    INSERT INTO games VALUES('${game}','${room}');INSERT INTO sessions VALUES('${session}','${game}','${room}','RUNNING');
    INSERT INTO devices VALUES(gen_random_uuid(),'${room}','test-agent',now());
  `);
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/061-krampus-radio.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/062-krampus-hint-writer.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/063-krampus-question-topic.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/064-krampus-ritual-table.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/065-krampus-mechanism-hints.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/066-krampus-action-history.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/067-krampus-observations.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/068-krampus-english.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/069-krampus-spoken-descriptions.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/070-krampus-bear-mouth.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/071-krampus-puzzle-scenes.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/072-krampus-observed-light.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/074-krampus-constellation.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/075-krampus-spoken-landmarks.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/076-krampus-dialogue-guide.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/077-krampus-conversation.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/078-krampus-grid-arrow.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/079-krampus-marked-tiles.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/080-krampus-tile-prerequisite.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/081-krampus-luna.sql",import.meta.url),"utf8"));
  await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/082-krampus-insert-mortar.sql",import.meta.url),"utf8"));
  const cup=(await pg.query("SELECT cards FROM krampus_radio_book LIMIT 1")).rows[0].cards.find(card=>card.id==="cup");
  for(const [language,action] of [["ru",/Вставьте ступу в ступицу/],["de",/Mörser in die Halterung/],["en",/mortar into its holder/]]){
    assert.match(cup.levels[language][1],action);
    assert.match(cup.guide[0].hint[language],action);
  }
  assert.doesNotMatch(JSON.stringify(cup),/Выньте пестик|вынимают пестик|Stößel aus dem Mörser|pestle out of the mortar/);
  assert.equal((await pg.query("SELECT writer FROM krampus_radio_book LIMIT 1")).rows[0].writer,"luna");
  await pg.exec("UPDATE krampus_radio_book SET writer='qwen'");
  await pg.exec("UPDATE krampus_radio_location SET enabled=true;UPDATE krampus_radio_book SET language='ru',conversation_enabled=true");
  const app=express();app.set("trust proxy","loopback");app.use(express.json({limit:"4mb"}));
  const server=app.listen(0,"127.0.0.1");await new Promise(r=>server.once("listening",r));
  const origin="http://127.0.0.1:"+server.address().port;
  const sockets=new Server(server);const deliveries=[];let online=true;let tableValues;let staleSensors=false;let sampleTime;
  const pass=(req,res,next)=>next();
  const router=express.Router();app.use("/api",router);
  const real=Boolean(process.env.RADIO_TEST_AUDIO);
  const sturmCalls=[];
  registerRadio({app:router,db:pg,io:sockets,verifyOperator:async token=>({permissions:token==="operator"?["devices:command"]:[]}),auth:pass,permit:()=>pass,allowedRoom:async()=>({id:room,location_id:loc}),
    synthesizeSturm:async(text,lang)=>{sturmCalls.push({text,lang});return Buffer.from("pcm-fixture");},
    agentDownloadAuth:(req,res,next)=>{req.agentId="test-agent";next();},
    roomAgentRequest:async(r,event,m)=>{
      if(!online)return {success:false,error:"EMPTY_AGENT_RESPONSE"};
      if(m.operation==="sensors")return {success:true,result:{updatedAt:sampleTime,stale:staleSensors,values:tableValues}};
      deliveries.push(m.id);
      if(!real)return {success:true};
      const responses=await sockets.timeout(8000).emitWithAck(event,m);
      return responses[0];
    }});
  t.after(()=>new Promise(r=>sockets.close(r)));
  if(real){
    const {io}=await import("../../../agents/room-agent/node_modules/socket.io-client/build/esm/index.js");
    const sock=io(origin,{transports:["websocket"]});await new Promise(r=>sock.once("connect",r));t.after(()=>sock.close());
    attachRadio(sock,{AGENT_TOKEN:"test",AGENT_ID:"test-agent",ROOM_ID:room,VPS_URL:origin,AUDIO_PLAYER:"ffplay"},()=>false);
  }
  const base="/rooms/"+room+"/krampus-radio";
  async function call(path,body,expected=200,headers={}){
    const res=await fetch(origin+"/api"+path,{method:body?"POST":"GET",headers:{"Content-Type":"application/json",...headers},body:body&&JSON.stringify(body)});
    const result=await res.json();assert.equal(res.status,expected,JSON.stringify(result));return result;
  }
  await t.test("the German demo serves the chosen take byte for byte",async()=>{
    const response=await fetch(origin+"/api/krampus-radio/demo/voice/de");
    assert.equal(response.status,200);
    const expected=await readFile(new URL("../../web/src/public/krampus-demo/sockel-leise-de.mp3",import.meta.url));
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),expected);
    assert.deepEqual(deliveries,[]);
  });
  await t.test("Sturm is the shared default, with local previews, exact repeats and operator approval",async t=>{
    const native=globalThis.fetch;
    let transcript="Was machen wir mit der Maske?",renders=0,broken=false;
    t.mock.method(globalThis,"fetch",async(url,opts)=>{
      if(url.endsWith("/hear-pcm/auto"))return Response.json({language:"de",text:transcript,unclear:false});
      if(url.endsWith("/sturm/de")){
        assert.deepEqual(opts.body,Buffer.from("pcm-fixture"));
        renders++;
        if(broken)return new Response("",{status:422});
        if(renders===1)return new Response("Voice busy",{status:503});
        return new Response("ash-fixture",{headers:{"content-type":"audio/mpeg"}});
      }
      if(!url.startsWith(origin))throw Error("unexpected external request");
      return native(url,opts);
    });
    await pg.exec("BEGIN");
    try{
      await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/088-krampus-sturm.sql",import.meta.url),"utf8"));
      await pg.exec("UPDATE krampus_radio_book SET language='de'");
      assert.equal((await call(base+"/book")).voice,"sturm");
      const sample=async path=>{
        const response=await fetch(origin+"/api/krampus-radio/demo/voice/"+path);
        assert.equal(response.status,200);
        return Buffer.from(await response.arrayBuffer());
      };
      for(const lang of ["de","ru","en"]){
        const current=await sample(lang);
        assert.ok(current.length>5000);
        assert.deepEqual(current,await sample(lang+"?voice=sturm"));
        for(const v of ["winter","frost"])assert.notDeepEqual(current,await sample(lang+"?voice="+v));
      }
      assert.equal(sturmCalls.length,0);
      const demo=previous=>call("/krampus-radio/demo/question",{data:"YQ==",previous});
      const hint=await demo();
      assert.equal(hint.audio,"data:audio/mpeg;base64,"+Buffer.from("ash-fixture").toString("base64"));
      assert.deepEqual(sturmCalls,[{text:hint.answer,lang:"de"}]);
      assert.equal(renders,2);
      transcript="Ich habe dich nicht gehört.";
      const repeat=await demo(hint.context);
      assert.equal(repeat.intent,"repeat");
      assert.equal(repeat.audio,hint.audio);
      await call(base+"/stage",{session,puzzle:"crystal"});
      const {epoch}=await call(base+"/session/"+session);
      const input={session,epoch,puzzle:"crystal",question:"Was machen wir mit der Maske?",answer:hint.answer};
      const draft=await call(base+"/draft",input);
      assert.equal(draft.status,"draft");
      const audio=await fetch(origin+"/api"+base+"/"+draft.id+"/audio");
      assert.equal(await audio.text(),"ash-fixture");
      assert.equal(sturmCalls.length,1);
      broken=true;
      const fresh={...input,answer:"Seht euch das Zeichen auf der Maske an."};
      await call(base+"/draft",fresh,503);
      broken=false;
      assert.equal((await call(base+"/draft",fresh)).status,"draft");
      assert.equal(sturmCalls.length,3);
      assert.deepEqual(deliveries,[]);
      for(const voice of ["frost","winter","sturm"]){
        const book=await call(base+"/book");
        const response=await fetch(origin+"/api"+base+"/book",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({...book,voice})});
        assert.equal(response.status,200,await response.text());
        assert.equal((await call(base+"/book")).voice,voice);
        assert.deepEqual(await sample("de"),await sample("de?voice="+voice));
      }
    }finally{await pg.exec("ROLLBACK");}
  });
  await t.test("phone demo reads the book without a running game or room commands",async()=>{
    const mock=express();
    let transcript={text:"мы потянули за шнур и отпустили",unclear:false};
    mock.post("/hear-pcm/auto",(_req,res)=>res.json({language:"ru",...transcript}));
    const recognizer=mock.listen(0,"127.0.0.1");
    await new Promise(resolve=>recognizer.once("listening",resolve));
    const original=process.env.KRAMPUS_SPEECH_URL;
    process.env.KRAMPUS_SPEECH_URL="http://127.0.0.1:"+recognizer.address().port;
    try{
      await pg.query("UPDATE sessions SET status='ENDED'");
      const demo=previous=>call("/krampus-radio/demo/question",{language:"ru",data:"YQ==",previous});
      const hint=await demo();
      assert.match(hint.audio,/^data:audio\/mpeg;base64,/);
      assert.equal(hint.text,transcript.text);
      assert.match(hint.answer,/подставке у медведя/i);
      transcript={text:"Und jetzt?",language:"de",unclear:false};
      const follow=await demo(hint.context);
      assert.equal(typeof follow.context,"string");
      assert.doesNotMatch(follow.context,/ankh/);
      assert.match(follow.answer,/Sockel.*allen Seiten/);
      assert.equal((await demo()).kind,"clarification");
      transcript={text:"What should we do with the mask?",language:"en",unclear:false};
      const english=await demo();assert.equal(english.language,"en");assert.match(english.answer,/mark.*mask/i);
      transcript={text:"Was machen wir mit der Maske?",language:"de",unclear:false};
      assert.match((await demo()).answer,/Masken/);
      transcript={text:"что дальше",unclear:false};
      assert.equal((await demo()).kind,"clarification");
      transcript={text:"",unclear:true};
      assert.equal((await demo()).answer,null);
      transcript={text:"остановите игру",unclear:false};
      assert.equal((await demo()).kind,"help");
      const simultaneous=await Promise.all(Array.from({length:10},()=>demo()));
      assert.ok(simultaneous.every(reply=>reply.kind==="help"));
      const turn=(text,language,previous)=>{
        transcript={text,language,unclear:false};
        return call("/krampus-radio/demo/question",{data:"YQ==",previous},200,{"X-Forwarded-For":"192.0.2.3"});
      };
      transcript={text:"Da oben ist ein lauter Sternbär. Was machen wir jetzt damit?",language:"de",unclear:true};
      const partial=await call("/krampus-radio/demo/question",{data:"YQ=="},200,{"X-Forwarded-For":"192.0.2.9"});
      assert.match(partial.answer,/Falls ich euch richtig verstanden habe.*Sternkarte/);
      transcript={text:"Beim Gitter-Sama-Anstanden. Wie kommen wir da raus?",language:"de",unclear:true};
      const gate=await call("/krampus-radio/demo/question",{data:"YQ=="},200,{"X-Forwarded-For":"192.0.2.9"});
      assert.match(gate.answer,/Falls ich euch richtig verstanden habe.*(Gitter|Stäbe)/);
      transcript={text:"Da oben sind lauter Stendel, was machm jetzt damit.",language:"de",unclear:false};
      const clipped=await call("/krampus-radio/demo/question",{data:"YQ=="},200,{"X-Forwarded-For":"192.0.2.19"});
      assert.equal(clipped.text,transcript.text);
      assert.match(clipped.answer,/Falls ich euch richtig verstanden habe.*Sternkarte/);
      transcript={text:"I check des immer noch ned.",language:"de",unclear:true};
      const stuck=await call("/krampus-radio/demo/question",{data:"YQ==",previous:clipped.context},200,{"X-Forwarded-For":"192.0.2.19"});
      assert.match(stuck.answer,/fünf größten Sterne.*Buchstaben/);
      const stars=await turn("Их app пробиотен ред mit Sternenbilde Lösung aber ich verstehe nicht, was ich weitermachen muss.","de");
      assert.match(stars.answer,/Sternkarte.*Habt ihr.*Buchstabenzylinder/);
      const again=await turn("Wie geht es weiter?","de",stars.context);
      assert.match(again.answer,/fünf größten Sterne/);
      const table=await turn("Чего не хватает на столе?","ru");
      assert.match(table.answer,/Какие предметы/);
      const list=await turn("У нас там уже лежат книга, кристалл и кубок","ru",table.context);
      assert.match(list.answer,/кристалл, книга, кубок/);
      assert.doesNotMatch(list.answer,/кот[её]л|анкх|нож/);
      const extra=await turn("Und noch ein Messer","de",list.context);
      assert.match(extra.answer,/Kristall, Buch, Kelch, Messer/);
      transcript={text:"",language:"de",unclear:true};
      const noise=await call("/krampus-radio/demo/question",{data:"YQ==",previous:extra.context},200,{"X-Forwarded-For":"192.0.2.3"});
      assert.equal(noise.answer,null);assert.equal(noise.context,extra.context);
      const followTable=await turn("What now?","en",noise.context);
      assert.match(followTable.answer,/crystal, book, goblet, knife/);
      assert.doesNotMatch(followTable.answer,/ankh/i);
      const changed=await turn("Was machen wir mit der Maske?","de",followTable.context);
      assert.match(changed.answer,/Masken/);
      const arrow=await turn("Okay, ich sehe ein Pfeil und ich könnte ein Teil bewegen, aber ich komme nicht weiter.","de",changed.context);
      assert.match(arrow.answer,/Reihenfolge/);
      const across=await turn("Nein, ich bin schon auf anderer Seite. Ich bin schon drin. Aber ich verstehe nicht, wie komme ich weiter.","de",arrow.context);
      assert.match(across.answer,/anderen Seite aufgefallen/);
      assert.doesNotMatch(across.answer,/Reihenfolge/);
      const beyond=await turn("Ich bin schon drüben. Was mache ich mit der Maske?","de",arrow.context);
      assert.match(beyond.answer,/Mask/);
      const before=await turn("Ich bin noch nicht auf der anderen Seite.","de",arrow.context);
      assert.doesNotMatch(before.answer,/anderen Seite aufgefallen/);
      assert.equal((await turn("Ich sehe einen Pfeil.","de")).kind,"clarification");
      const entry=await turn("Ich habe erst angefangen. Wie komme ich in den nächsten Raum?","de");
      assert.match(entry.answer,/Gitter/);assert.doesNotMatch(entry.answer,/unten rechts|rechten unteren/);
      const gateOnly=await turn("Ich sehe ein Kitter und sonst nichts.","de",entry.context);
      assert.match(gateOnly.answer,/rechten unteren/);
      const nothing=await turn("Nothing special.","en",gateOnly.context);
      assert.match(nothing.answer,/mov|order|sequence/i);
      transcript={text:"beim Gitter-Sama angstanden. Wie kommen wir daraus?",language:"de",unclear:true};
      const clippedGate=await demo();
      assert.match(clippedGate.answer,/Gitter/);
      const englishGate=await turn("I see nothing special","en",clippedGate.context);
      assert.match(englishGate.answer,/order|move/i);
      const russianGate=await turn("Мы уже осмотрели правый нижний угол","ru",englishGate.context);
      assert.match(russianGate.answer,/прутья/);
      const firstNo=await turn("Nein, ich sehe nichts Besonderes.","de",entry.context);
      assert.match(firstNo.answer,/rechten unteren/);
      const looked=await turn("Мы уже осмотрели правый нижний угол","ru",firstNo.context);
      assert.match(looked.answer,/подвиж|последовательност/);
      assert.equal((await turn("Nein, ich sehe nichts Besonderes.","de")).kind,"clarification");
      const ambiguous=await turn("Was soll ich mit dem Stern machen?","de");
      assert.match(ambiguous.answer,/Tisch.*über euch/);
      assert.deepEqual(deliveries,[]);
      assert.equal((await pg.query("SELECT * FROM krampus_radio_state")).rows.length,0);
    }finally{
      if(original===undefined)delete process.env.KRAMPUS_SPEECH_URL;
      else process.env.KRAMPUS_SPEECH_URL=original;
      await new Promise(resolve=>recognizer.close(resolve));
      await pg.query("UPDATE sessions SET status='RUNNING'");
    }
  });
  await call(base+"/stage",{session,puzzle:"crystal"});
  const question="Что делать с маской?";
  const paired=await call(base+"/pair",{session});
  const phone=connectRadio(origin+"/krampus-intercom",{auth:{channel:paired.channel},transports:["websocket"],autoConnect:false});
  const receiver=connectRadio(origin+"/krampus-intercom",{auth:{room,session,token:"operator"},transports:["websocket"],autoConnect:false});
  const ready=socket=>new Promise((resolve,reject)=>{socket.once("ready",resolve);socket.once("connect_error",reject);socket.connect();});
  try{
    const forbidden=connectRadio(origin+"/krampus-intercom",{auth:{room,session,token:"no-access"},autoConnect:false});
    try{await assert.rejects(ready(forbidden),/RADIO_UNAVAILABLE/);}finally{forbidden.disconnect();}
    await Promise.all([ready(phone),ready(receiver)]);
    const firstId=phone.id;
    if(!real){
      const saved={text:"Was jetzt?",key:crypto.randomUUID(),kind:"question"};
      await pg.query("UPDATE krampus_radio_state SET question=$1 WHERE session_id=$2",[saved,session]);
      for(const cancel of [true,false]){
        const {ticket}=await phone.timeout(2000).emitWithAck("transmit");
        assert.equal((await call(base+"/session/"+session)).question.key,saved.key);
        phone.emit("end");
        const old=process.env.KRAMPUS_SPEECH_URL;
        process.env.KRAMPUS_SPEECH_URL="http://127.0.0.1:1";
        try{
          const reply=await call("/krampus-radio/question",{ticket,cancel,data:cancel?"":"AAAA"});
          assert.equal(reply.ignored,true);
          assert.deepEqual((await call(base+"/session/"+session)).question,saved);
        }finally{if(old)process.env.KRAMPUS_SPEECH_URL=old;else delete process.env.KRAMPUS_SPEECH_URL;}
      }
      await pg.query("UPDATE krampus_radio_state SET question=null WHERE session_id=$1",[session]);
    }
    for(let i=0;i<2;i++){
      const {ticket}=await phone.timeout(2000).emitWithAck("transmit");assert.ok(ticket);
      const frame=new Promise(resolve=>receiver.once("pcm",resolve));phone.emit("pcm",Buffer.from([1,0,2,0]));
      assert.deepEqual(Buffer.from(await frame),Buffer.from([1,0,2,0]));
      assert.equal((await phone.timeout(2000).emitWithAck("transmit")).error,"BUSY");
      phone.emit("end");
      if(!real){const old=process.env.KRAMPUS_SPEECH_URL;
        process.env.KRAMPUS_SPEECH_URL="http://127.0.0.1:1";
        try{await call("/krampus-radio/question",{ticket,data:"AAAA"});}finally{if(old)process.env.KRAMPUS_SPEECH_URL=old;else delete process.env.KRAMPUS_SPEECH_URL;}
      }else await call("/krampus-radio/question",{ticket,data:(await readFile(process.env.RADIO_TEST_AUDIO)).toString("base64")});
      assert.equal(phone.id,firstId);
    }
    assert.equal(deliveries.length,0);
  }finally{phone.disconnect();receiver.disconnect();}
  const first=await call(base+"/listen",{session});
  assert.equal((await call("/krampus-radio/channel",{channel:first.channel})).ticket,first.ticket);
  const next=await call(base+"/listen",{session});assert.equal(first.channel,next.channel);assert.notEqual(first.ticket,next.ticket);
  await call("/krampus-radio/recording",{ticket:first.ticket},410);
  await call("/krampus-radio/recording",{ticket:next.ticket});

  const questionKey=crypto.randomUUID();
  await pg.query("UPDATE krampus_radio_state SET question=$1 WHERE session_id=$2",[JSON.stringify({key:questionKey}),session]);
  const turn={session,epoch:1,questionKey};
  await t.test("a generic opening in a fresh session cannot inherit the table from sensors",async()=>{
    const saved=(await pg.query("SELECT automatic,puzzle FROM krampus_radio_state WHERE session_id=$1",[session])).rows[0];
    await pg.query("UPDATE krampus_radio_state SET automatic=true,puzzle='ritual-table' WHERE session_id=$1",[session]);
    tableValues={game:1,table0:1,table1:0,table2:1,table3:1,table4:1};
    await pg.exec("UPDATE krampus_radio_book SET writer='luna'");
    try{
      const hint=await call(base+"/proposal",{...turn,question:"Hallo, wie brauchen wir einen Tipp?"});
      assert.equal(hint.topicId,"grid");assert.equal(hint.level,0);assert.match(hint.reason,/предлагает начать/);assert.match(hint.answer,/реш[её]тк/i);
      assert.equal(hint.debug.session,session);assert.equal(hint.debug.input,undefined);
    }finally{
      await pg.exec("UPDATE krampus_radio_book SET writer='qwen'");
      tableValues={};
      await pg.query("UPDATE krampus_radio_state SET automatic=$2,puzzle=$3 WHERE session_id=$1",[session,saved.automatic,saved.puzzle]);
    }
  });
  if(process.env.KRAMPUS_LIVE_EVAL==="1")await t.test("opt-in real Luna evaluation through isolated operator and demo endpoints",async t=>{
    const oldKey=process.env.KRAMPUS_OPENAI_API_KEY;
    assert.ok(process.env.KRAMPUS_EVAL_KEY);
    process.env.KRAMPUS_OPENAI_API_KEY=process.env.KRAMPUS_EVAL_KEY;
    t.after(()=>{if(oldKey===undefined)delete process.env.KRAMPUS_OPENAI_API_KEY;else process.env.KRAMPUS_OPENAI_API_KEY=oldKey;});
    assert.ok(!real,"disable physical audio during evaluation");
    const native=globalThis.fetch;
    let transcript,previous;
    t.mock.method(globalThis,"fetch",async(url,opts)=>{
      if(url.endsWith("/hear-pcm/auto"))return Response.json(transcript);
      if(/\/(speak|frost)\//.test(url))return new Response(Buffer.from("fixture"));
      return native(url,opts);
    });
    const oldValues=tableValues;
    await pg.exec("BEGIN");
    try{
      for(const file of ["083-krampus-spoken-mask","084-krampus-knife-word","085-krampus-room-scenario","087-krampus-pictures"])
        await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/"+file+".sql",import.meta.url),"utf8"));
      await pg.exec("UPDATE krampus_radio_book SET writer='luna',conversation_enabled=true; UPDATE krampus_radio_state SET automatic=true,puzzle=null");
      tableValues={game:1,mask:0,table2:0,table4:0};
      const live=async(question,language)=>{
        await pg.query("UPDATE krampus_radio_state SET question=$1 WHERE session_id=$2",[{key:questionKey,language},session]);
        const h=await call(base+"/proposal",{...turn,question});
        console.log("REAL live",h.insight?.origin,h.insight?.stage,h.answer);
        assert.equal(h.debug.model,"gpt-6-luna");
        if(h.insight.origin!=="luna")console.log("Rejected",h.debug.result,h.debug.writing?.reason);
        assert.ok(h.debug.result&&h.debug.status==="sent");
        return h.answer;
      };
      const demo=async(text,language)=>{
        transcript={text,language,unclear:false};
        const h=await call("/krampus-radio/demo/question",{data:"YQ==",previous});
        previous=h.context;
        const row=(await pg.query("SELECT state FROM krampus_demo_turn WHERE id=$1",[previous])).rows[0];
        console.log("REAL demo",row.state.coach?.origin,row.state.coach?.stage,h.answer);
        assert.equal(h.debug,undefined);
        return h.answer;
      };
      const checks=[];
      checks.push([await live("Okay, was mache ich als nächstes? Wir brauchen wieder ein Hinweis.","de"),/Maske/i]);
      checks.push([await live("Wie soll ich das denn wiegen?","de"),/Waag|Gewicht|Schale/i]);
      const audio="real-replay-test";
      await pg.query("INSERT INTO krampus_radio_audio VALUES($1,$2,'audio/mpeg')",[audio,Buffer.from("original")]);
      const last=(await pg.query(`INSERT INTO krampus_radio_draft(session_id,room_id,location_id,epoch,revision,puzzle,level,answer,answer_language,audio_key,expires,status,started_at,guide_memory)
        SELECT $1,$2,$3,1,revision,'crystal',0,'Schaut auf die Maske.','de',$4,now()-interval '1 minute','finished',now(),$5
        FROM krampus_radio_book WHERE game_id=$6 RETURNING id`,[session,room,loc,audio,{coach:{stage:"crystal/mask",specificity:1}},game])).rows[0];
      const replay=await call(base+"/proposal",{...turn,question:"Ich habe dich nicht gehört."});
      assert.equal(replay.replayId,last.id);
      const clearer=await live("Ich verstehe nicht, was meinen Sie damit.","de");
      assert.notEqual(clearer,replay.answer);
      checks.push([clearer,/Maske|Zeichen|Ankh/i]);
      await pg.query("INSERT INTO krampus_radio_action VALUES($1,'activatedMask',now())",[session]);
      tableValues.table4=1;
      checks.push([await live("Что дальше?","ru"),/книг/i]);
      checks.push([await demo("Wir sind schon durch das Gitter und stehen vor dem Bären. Es fehlt ein Zahn.","de"),/Maul|Schnur|Seil|Rachen/i]);
      const original=checks.at(-1)[0];
      assert.equal(await demo("Ich habe dich nicht gehört.","de"),original);
      const simpler=await demo("Ich verstehe nicht, was meinen Sie damit.","de");
      assert.notEqual(simpler,original);
      checks.push([simpler,/Maul|Schnur|Seil|Rachen|zieh|tast/i]);
      checks.push([await demo("I check des immer noch ned.","de"),/Maul|Schnur|Seil|Rachen|zieh|tast/i]);
      checks.push([await demo("We matched the stars to the map and now have Greek letters. What next?","en"),/book|alphabet/i]);
      checks.push([await demo("Теперь уже перевели их на латиницу. Где само слово?","ru"),/слов/i]);
      assert.deepEqual(deliveries,[]);
      for(const [text,pattern] of checks)assert.match(text,pattern);
      assert.doesNotMatch(checks[0][0],/Masken/i);
      assert.doesNotMatch(checks.at(-1)[0],/порядке зв[её]зд|порядке на карте|слева направо|демос|demos/iu);
    }finally{
      tableValues=oldValues;
      await pg.exec("ROLLBACK");
    }
  });
  await t.test("live and demo stay on confirmed progress if Luna jumps ahead or is offline",async t=>{
    const key=process.env.KRAMPUS_OPENAI_API_KEY;
    const native=globalThis.fetch;
    const oldValues=tableValues;
    let transcript,offline=false;
    t.mock.method(globalThis,"fetch",async(url,opts)=>{
      if(url.endsWith("/hear-pcm/auto"))return Response.json(transcript);
      if(/\/(speak|frost)\//.test(url))return new Response(Buffer.from(opts.body));
      if(url!=="https://api.openai.com/v1/responses")return native(url,opts);
      if(offline)throw new Error("offline");
      const data=JSON.parse(opts.body);
      const result=data.text.format.name==="radio_plan"
        ?{stage:"tooth/tooth",answer:"Setzt den Zahn ein.",source:"слова команды"}:{allowed:false};
      return Response.json({output:[{content:[{type:"output_text",text:JSON.stringify(result)}]}]});
    });
    await pg.exec("BEGIN");
    try{
      process.env.KRAMPUS_OPENAI_API_KEY="fixture";
      for(const file of ["083-krampus-spoken-mask","084-krampus-knife-word","085-krampus-room-scenario","087-krampus-pictures"])
        await pg.exec(await readFile(new URL("../../../infra/postgres/migrations/"+file+".sql",import.meta.url),"utf8"));
      await pg.exec("UPDATE krampus_radio_book SET writer='luna',conversation_enabled=true");
      await pg.query("UPDATE krampus_radio_state SET automatic=true,puzzle=null,question=$1 WHERE session_id=$2",[{key:questionKey,language:"de"},session]);
      const {cards}=(await pg.query("SELECT cards FROM krampus_radio_book WHERE game_id=$1",[game])).rows[0];
      assert.match(cards.find(c=>c.id==="crystal").guide[0].hint.de,/leuchtenden Augen/);
      const unavailable=async()=>{throw Error("offline")};
      const hintFor=(question,language,evidence={},dialogue=[],model=unavailable)=>
        coach({cards,writer:"luna",language,evidence,dialogue},question,undefined,model);
      const player=text=>({role:"player",text});
      const spoken=(puzzle,text)=>({role:"krampus",puzzle,text});
      for(const [language,missing,found,recipe,gate,letters] of [
        ["ru","У медведя не хватает зуба","Мы нашли зуб.","Мы нашли рецепт в книге.","Мы уже прошли решётку.","У нас есть буквы, где слово?"],
        ["de","Es fehlt einen Zahn.","Wir haben den Zahn gefunden.","Wir haben das Rezept gefunden.","Wir sind schon drinnen.","Ich habe schon Buchstaben, wo ist das Wort?"],
        ["en","The bear is missing a tooth.","We found a tooth.","We found the recipe.","We are already through.","We have the letters, where is the word?"]
      ]){
        for(const [question,expected] of [[missing,"ankh/bear"],[found,"tooth/tooth"],[recipe,"cup/balance"],[gate,"ankh/bear"],[letters,"knife/word"]]){
          const hint=await hintFor(question,language);
          assert.equal(hint?.insight.stage,expected,language+" "+question);
          assert.equal(hint.insight.origin,"unavailable");
        }
        for(const [action,expected] of [["pulledRope","ankh/base"],["activatedMask","tiles/spell"],["reachedTileThreshold","tiles/chest"],["triggeredTooth","tooth/redLight"]]){
          const hint=await hintFor("?",language,{events:[{action}]});
          assert.equal(hint?.insight.stage,expected,language+" "+action);
        }
      }
      for(const [lang,clocks,landscape,map,matched,greek,latin] of [
        ["de","Wie stellen wir die Uhren ein?","Wir haben das Bild mit der Landschaft gefunden.","Wir haben die Sternkarte gefunden.","Wir haben die Sterne auf der Karte zugeordnet.","Wir haben die griechischen Buchstaben.","Wir haben die lateinischen Buchstaben."],
        ["ru","Как выставить часы?","Мы нашли картину с пейзажем.","Мы нашли звёздную карту.","Мы сопоставили звёзды с картой.","У нас есть греческие буквы.","Мы получили латинские буквы."],
        ["en","How do we set the clocks?","We found the landscape painting.","We found the star map.","We matched the stars on the map.","We have the Greek letters.","We have the Latin letters."]
      ]){
        const dialogue=[];
        for(const [question,stage] of [[clocks,"elements/landscape"],[landscape,"elements/dials"],[map,"knife/map"],[matched,"knife/symbols"],[greek,"knife/alphabet"],[latin,"knife/word"]]){
          const hint=await hintFor(question,lang,{},dialogue);
          assert.equal(hint?.insight.stage,stage,question);
          dialogue.push(player(question),spoken(hint.card.id,hint.answer));
          assert.equal((await hintFor("?",lang,{},dialogue))?.insight.stage,stage,question+" follow-up");
        }
      }
      assert.equal((await hintFor("Мы нашли картину рядом со звёздной картой.","ru"))?.insight.stage,"elements/dials");
      assert.equal((await hintFor("We found the letters on the star map.","en"))?.insight.stage,"knife/alphabet");
      assert.equal((await hintFor("Was jetzt?","de",{},[player("Wir haben die Landschaft gefunden."),spoken("knife","Sucht die Sternkarte.")]))?.insight.stage,"knife/stars");
      const aligned={fresh:true,readings:[1,2,3,4].map(n=>({key:"plate"+n+"Home",value:1}))};
      assert.equal((await hintFor("Was jetzt?","de",aligned))?.insight.stage,"knife/stars");
      assert.equal((await hintFor("Wir haben die Sternkarte nicht gefunden.","de"))?.insight.stage,"knife/stars");
      assert.equal((await hintFor("Wie stellen wir die Uhren ein?","de",{},[player("Wir haben die Sternkarte gefunden.")]))?.insight.stage,"elements/landscape");
      const history=[player("Wir haben das Rezept gefunden."),spoken("cup","Wiegt die Zutaten.")];
      const wrong=async(k,task,data,name)=>{
        if(name==="radio_understand")return {explicitTask:false,focus:"cup",meaning:"Рецепт найден"};
        if(name==="radio_check")return {allowed:false};
        const input=JSON.parse(data);
        assert.ok(input.options["cup/balance"]&&input.options["elements/landscape"]);
        assert.equal(input.approvedHint,undefined);
        return {stage:"cup/balance",answer:"Sucht das Rezept im Buch und wiegt die Zutaten."};
      };
      const rejected=await hintFor("Was jetzt?","de",{},history,wrong);
      assert.equal(rejected.insight.origin,"rejected");
      assert.doesNotMatch(rejected.answer,/Sucht/);
      const accepted=await hintFor("Was jetzt?","de",{},history,async(k,t,d,n)=>
        n==="radio_check"?{allowed:true}:{stage:"cup/balance",answer:"Legt eine Zutat auf die Waage."});
      assert.equal(accepted.insight.origin,"luna");
      assert.equal(accepted.answer,"Legt eine Zutat auf die Waage.");
      assert.equal((await hintFor("Was jetzt?","de",{},[spoken("cup","Findet das Rezept.")])).insight.stage,"cup/mortar");
      assert.equal((await hintFor("Was jetzt?","de",{fresh:false,readings:[{key:"mortar",value:1}]})).insight.stage,"grid/locate");
      assert.equal((await hintFor("Was jetzt?","de",{},[player("Wir haben den Zahn nicht gefunden."),spoken("ankh","Schaut ins Maul.")])).insight.stage,"ankh/bear");
      tableValues={game:1,mortar:0,table4:1,table2:1,table1:0};
      const live=question=>call(base+"/proposal",{...turn,question});
      let previous;
      const demo=async(text,language="de")=>{
        transcript={text,language,unclear:false};
        const response=await call("/krampus-radio/demo/question",{data:"YQ==",previous});
        assert.equal(response.kind,"hint",text);
        previous=response.context;
        return response.answer;
      };
      for(const text of ["Wir sind schon drinnen, aber wir kommen nicht weiter.","Es fehlt einen Zahn."]){
        const hint=await live(text);
        assert.equal(hint.insight.stage,"ankh/bear");
        assert.match(hint.answer,/Maul/);
        assert.match(await demo(text),/Maul/);
      }
      offline=true;
      assert.match(await demo("Ich habe noch nichts gefunden."),/Maul/);
      assert.match(await demo("Ich sehe nichts im Kessel."),/Mörser/);
      const full="Okay, das haben wir schon, aber wir haben das schon auch im Buch gefunden. Aber ich verstehe nicht, was mache ich weiter? Es gibt irgendwelche Zahlen, Fragezeichen, irgendwelche Elemente.";
      assert.match(await demo(full),/Schale|Gewicht|Wieg/i);
      const recipe="Das Rezept haben wir schon im Buch gefunden. Was mache ich weiter?";
      assert.match(await demo(recipe),/Schale|Gewicht|Wieg/i);
      assert.match(await demo("Was mache ich als nächstes?"),/Schale|Gewicht|Wieg/i);
      tableValues.mortar=1;
      previous=undefined;
      for(const [question,answer] of [
        ["Wie stellen wir die Uhren ein?",/Landschaft/],
        ["Wir haben das Bild mit der Landschaft gefunden.",/römische Zahl/],
        ["Wir sehen Sterne an der Decke.",/Sternkarte/],
        ["Wir haben die Sternkarte gefunden.",/größten Sterne/],
        ["Wir haben die griechischen Buchstaben.",/Alphabet im Buch/],
        ["Wir haben die lateinischen Buchstaben.",/Wort/]
      ]){
        assert.match((await live(question)).answer,answer,question);
        assert.match(await demo(question),answer,question);
      }
      await pg.query("INSERT INTO krampus_radio_utterance(question_key,session_id,original,language,kind) VALUES($1,$2,$3,'de','question')",[crypto.randomUUID(),session,recipe]);
      const next="Okay, was mache ich als nächstes? Wir brauchen wieder ein Hinweis.";
      const balance=await live(next);
      assert.equal(balance.insight.stage,"cup/balance");
      assert.match(balance.answer,/Schale|Gewicht|Wieg/i);
      assert.equal(balance.debug.status,"failed");
      tableValues.table2=0;tableValues.table4=0;
      await pg.query("INSERT INTO krampus_radio_utterance(question_key,session_id,original,language,kind) VALUES($1,$2,$3,'de','question')",[crypto.randomUUID(),session,"Wir haben die Kristalle für das Rezept gefunden."]);
      const mask=await live(next);
      assert.equal(mask.insight.stage,"crystal/mask");
      assert.match(mask.answer,/Maske/);
      assert.equal((await live("Wie geht das mit der Waage?")).insight.stage,"cup/balance");
      assert.match((await live("Wie soll ich das denn wiegen?")).answer,/Waag|Schale|Gewicht/i);
      await pg.query("INSERT INTO krampus_radio_action(session_id,action,observed_at) VALUES($1,'activatedMask',now()) ON CONFLICT DO NOTHING",[session]);
      tableValues.mask=0;tableValues.table4=1;
      assert.equal((await live(next)).insight.stage,"tiles/spell");
      assert.deepEqual(deliveries,[]);
    }finally{
      tableValues=oldValues;
      if(key===undefined)delete process.env.KRAMPUS_OPENAI_API_KEY;else process.env.KRAMPUS_OPENAI_API_KEY=key;
      await pg.exec("ROLLBACK");
    }
  });
  await t.test("radio and demo distinguish repeat, rephrase and stronger without automatically sending",async t=>{
    const oldKey=process.env.KRAMPUS_OPENAI_API_KEY;
    process.env.KRAMPUS_OPENAI_API_KEY="fixture";
    const native=globalThis.fetch;
    const calls=[];
    let transcript;
    const responses={
      ru:["Проверьте решётку.","Осмотрите решётку справа внизу."],
      de:["Schaut zum Gitter.","Schaut unten rechts am Gitter."],
      en:["Check the gate.","Check the bottom right corner of the gate."]
    };
    t.mock.method(globalThis,"fetch",async(url,opts)=>{
      if(url.endsWith("/hear-pcm/auto"))return Response.json(transcript);
      if(/\/(speak|frost)\//.test(url))return new Response(Buffer.from(opts.body));
      if(url!=="https://api.openai.com/v1/responses")return native(url,opts);
      const data=JSON.parse(opts.body),name=data.text.format.name,input=JSON.parse(data.input);
      calls.push(name);
      const result=name==="radio_plan"&&["simplify","stronger"].includes(input.intent)?{stage:"grid/boards",answer:responses[input.language][input.intent==="simplify"?0:1],source:"история"}:
        name==="radio_plan"?{stage:"grid/locate",answer:"Schaut euch das Gitter an.",source:"слова команды",done:"Старт",problem:"Где проход?"}:
        {allowed:true,addsDetail:true};
      return Response.json({output:[{content:[{type:"output_text",text:JSON.stringify(result)}]}]});
    });
    const demo=(text,language,previous)=>{
      transcript={text,language,unclear:false};
      return call("/krampus-radio/demo/question",{data:"YQ==",previous});
    };
    await pg.exec("BEGIN");
    try{
      await pg.exec("UPDATE krampus_radio_book SET writer='luna',conversation_enabled=true");
      await pg.query("UPDATE krampus_radio_state SET automatic=true,puzzle=null WHERE session_id=$1",[session]);
      const audio="exact-replay-test";
      await pg.query("INSERT INTO krampus_radio_audio VALUES($1,$2,'audio/mpeg')",[audio,Buffer.from("original")]);
      const last=(await pg.query(`INSERT INTO krampus_radio_draft(session_id,room_id,location_id,epoch,revision,puzzle,level,answer,answer_language,audio_key,expires,status,started_at,guide_memory)
        SELECT $1,$2,$3,1,revision,'grid',0,'Schaut euch das Gitter an.','de',$4,now()-interval '1 minute','finished',now(),$5
        FROM krampus_radio_book WHERE game_id=$6 RETURNING id`,[session,room,loc,audio,{coach:{stage:"grid/locate",specificity:1}},game])).rows[0];
      assert.equal((await demo("Repeat please","en")).kind,"no-history");
      const first=await demo("Wir sehen ein Gitter","de");
      assert.ok(first.audio);
      for(const [language,repeat,simplify,stronger] of [
        ["ru","Повтори, я не расслышал","Объясни проще","Мы всё равно не понимаем, что делать"],
        ["de","Bitte wiederholen","Sag es einfacher","Wir kommen immer noch nicht weiter"],
        ["de","Sog's no amoi bitte","I check des ned","I check des immer noch ned"],
        ["en","I didn't catch that","Please rephrase","We're still stuck"]
      ]){
        await pg.query("UPDATE krampus_radio_state SET question=$1 WHERE session_id=$2",[{key:questionKey,language},session]);
        const live=question=>call(base+"/proposal",{...turn,question});
        calls.length=0;
        const replay=await live(repeat),again=await demo(repeat,language,first.context);
        assert.equal(replay.replayId,last.id);assert.equal(again.context,first.context);
        assert.equal(again.audio,first.audio);assert.equal(again.answerLanguage,"de");assert.deepEqual(calls,[]);
        const simple=await demo(simplify,language,again.context);
        const detail=await demo(stronger,language,simple.context);
        for(const hint of [simple,await live(simplify)]){
          assert.equal(hint.intent,"simplify");assert.equal(hint.answer,responses[language][0]);assert.equal(hint.insight.specificity,2);
        }
        for(const hint of [detail,await live(stronger)]){
          assert.equal(hint.intent,"stronger");assert.equal(hint.answer,responses[language][1]);assert.equal(hint.insight.specificity,hint===detail?3:2);
        }
        assert.equal(calls.filter(n=>n==="radio_check").length,4);
        assert.deepEqual(deliveries,[]);
      }
    }finally{
      await pg.exec("ROLLBACK");
      if(oldKey===undefined)delete process.env.KRAMPUS_OPENAI_API_KEY;else process.env.KRAMPUS_OPENAI_API_KEY=oldKey;
    }
  });
  await t.test("operator previews the composed Luna wording and can edit it before sending",async t=>{
    const oldKey=process.env.KRAMPUS_OPENAI_API_KEY;
    process.env.KRAMPUS_OPENAI_API_KEY="fixture";
    const originalFetch=globalThis.fetch;
    const custom="Присмотритесь к медведю: он поможет разобраться со знаками.";
    const edit="Ищите зацепку у медведя.";
    const calls=[];
    t.mock.method(globalThis,"fetch",async(url,options)=>{
      if(url!=="https://api.openai.com/v1/responses")return originalFetch(url,options);
      const name=JSON.parse(options.body).text.format.name;
      calls.push(name);
      const result=name==="radio_plan"?{stage:"tiles/pattern",answer:custom,source:"слова команды",done:"Нашли детали",problem:"Неясен порядок"}:{allowed:true};
      return Response.json({usage:{input_tokens:100,output_tokens:10,input_tokens_details:{cached_tokens:20}},output:[{content:[{type:"output_text",text:JSON.stringify(result)}]}]});
    });
    try{
      await pg.exec("UPDATE krampus_radio_book SET writer='luna'");
      const input={...turn,topicOverride:"tiles",question:"На деревянных плитках разные знаки, что с ними делать?"};
      const hint=await call(base+"/proposal",input);
      assert.equal(hint.answer,custom);assert.equal(hint.debug.writing.status,"accepted");
      assert.equal(hint.debug.metrics.calls,3);
      assert.equal(hint.debug.metrics.input,300);
      assert.equal(hint.debug.metrics.cached,60);
      assert.equal(hint.debug.metrics.output,30);
      for(const answer of [custom,edit]){
        const {createHash}=await import("node:crypto");
        const key=createHash("sha256").update(JSON.stringify([answer,"ru","winter",voiceProfile.version,null])).digest("hex");
        await pg.query("INSERT INTO krampus_radio_audio VALUES($1,$2,'audio/mpeg') ON CONFLICT DO NOTHING",[key,Buffer.from("fixture")]);
        const draft=await call(base+"/draft",{...input,level:hint.level,answer,coach:hint.insight,tableReading:hint.tableReading});
        assert.equal(draft.answer,answer);assert.equal(draft.status,"draft");
        assert.equal((await pg.query("SELECT audio_key FROM krampus_radio_draft WHERE id=$1",[draft.id])).rows[0].audio_key,key);
        await call(base+"/"+draft.id+"/reject",{});
      }
      assert.deepEqual(calls,["radio_understand","radio_plan","radio_check"]);assert.deepEqual(deliveries,[]);
    }finally{
      if(oldKey===undefined)delete process.env.KRAMPUS_OPENAI_API_KEY;else process.env.KRAMPUS_OPENAI_API_KEY=oldKey;
      await pg.exec("UPDATE krampus_radio_book SET writer='qwen'");
    }
  });
  await t.test("operator dialogue remembers only played instructions and branches on the reported step",async()=>{
    const card=(await pg.query("SELECT cards FROM krampus_radio_book")).rows[0].cards.find(c=>c.id==="knife");
    const steps=card.guide;
    const ask=question=>call(base+"/proposal",{...turn,question});
    const play=async(question)=>{
      const hint=await ask(question);
      const {createHash}=await import("node:crypto");
      const key=createHash("sha256").update(JSON.stringify([hint.answer,"ru","winter",voiceProfile.version,null])).digest("hex");
      await pg.query("INSERT INTO krampus_radio_audio VALUES($1,$2,'audio/mpeg') ON CONFLICT DO NOTHING",[key,Buffer.from("fixture")]);
      const draft=await call(base+"/draft",{...turn,question,answer:hint.answer});
      await pg.query("UPDATE krampus_radio_draft SET status='finished',started_at=clock_timestamp() WHERE id=$1",[draft.id]);
      return draft;
    };
    const first=await play(steps[0].done.ru);
    assert.equal(first.answer,steps[1].hint.ru);
    const second=await play("Я всё равно не понимаю");
    assert.equal(second.answer,steps[1].ask.ru);
    assert.equal((await ask("Уже выбрали")).answer,steps[2].hint.ru);
    assert.equal((await ask("Ещё нет")).answer,steps[1].hint.ru);
    await pg.query("DELETE FROM krampus_radio_draft WHERE id=ANY($1::uuid[])",[[first.id,second.id]]);
  });
  await t.test("semantic matching can select a book topic but cannot compose a hint or override an alert",async()=>{
    const matcher=express();matcher.use(express.json());
    let id="grid",calls=0,prepared;
    matcher.post("/topics/prepare",(req,res)=>{
      prepared=req.body.cards;
      res.json({ready:true});
    });
    matcher.post("/topic",(req,res)=>{
      calls++;
      assert.ok(req.body.cards.find(card=>card.id==="grid").examples.some(line=>line.includes("Eisen")));
      res.json({id,answer:"Unapproved text"});
    });
    const mock=matcher.listen(0,"127.0.0.1");await new Promise(r=>mock.once("listening",r));
    const old=process.env.KRAMPUS_WRITER_URL;
    process.env.KRAMPUS_WRITER_URL="http://127.0.0.1:"+mock.address().port;
    try{
      await pg.query("UPDATE krampus_radio_book SET writer='book' WHERE game_id=$1",[game]);
      await prepareRadioTopics(pg);
      assert.ok(prepared.find(card=>card.id==="grid").examples.some(line=>line.includes("Eisen")));
      assert.ok(prepared.some(card=>card.id==="@continue"));
      const ask=()=>call(base+"/proposal",{...turn,question:"Die Absperrung versperrt uns den Durchgang."});
      const hint=await ask();assert.equal(hint.topicId,"grid");assert.match(hint.reason,/по смыслу/);
      assert.doesNotMatch(hint.answer,/Unapproved/);
      id="missing";assert.equal((await ask()).clarifying,true);
      await call(base+"/proposal",{...turn,question:"Die Maske gibt keinen Ton von sich."},409);
      assert.equal(calls,2);assert.deepEqual(deliveries,[]);
    }finally{
      await pg.query("UPDATE krampus_radio_book SET writer='qwen' WHERE game_id=$1",[game]);
      if(old===undefined)delete process.env.KRAMPUS_WRITER_URL;else process.env.KRAMPUS_WRITER_URL=old;
      await new Promise(resolve=>mock.close(resolve));
    }
  });
  tableValues={table0:0,table1:0,table2:0,table3:0,table4:1};
  const tableTurn={...turn,question:"Чего не хватает на столе?"};
  const lastItem=await call(base+"/proposal",tableTurn);
  assert.equal(lastItem.topicId,"ankh");assert.match(lastItem.answer,/медвед/);assert.match(lastItem.reason,/4 из 5/);
  const {createHash:hashAudio}=await import("node:crypto");
  const itemKey=hashAudio("sha256").update(JSON.stringify([lastItem.answer,"ru","winter",voiceProfile.version,null])).digest("hex");
  await pg.query("INSERT INTO krampus_radio_audio VALUES($1,$2,'audio/mpeg') ON CONFLICT DO NOTHING",[itemKey,Buffer.from("fixture")]);
  const guarded=await call(base+"/draft",{...tableTurn,tableReading:lastItem.tableReading,answer:lastItem.answer});
  tableValues.table4=0;
  await call(base+"/"+guarded.id+"/send",{},409);
  assert.equal((await call(base+"/"+guarded.id+"/status")).status,"expired");
  await call(base+"/draft",{...tableTurn,tableReading:lastItem.tableReading,answer:lastItem.answer},409);
  assert.match((await call(base+"/proposal",tableTurn)).answer,/Все пять/);
  for(const [index,topic] of ["crystal","book","cup","knife","ankh"].entries()){
    const key="table"+index;
    tableValues[key]=1;
    const onlyMissing=await call(base+"/proposal",tableTurn);
    assert.equal(onlyMissing.topicId,topic,key);
    if(topic==="book")assert.match(onlyMissing.answer,/очертаниям пустого места/);
    tableValues[key]=0;
  }
  tableValues.table2=1;tableValues.table4=1;
  const freePlaces=await call(base+"/proposal",tableTurn);
  assert.match(freePlaces.answer,/свободным местам/);assert.match(freePlaces.reason,/кубок, анкх/);
  assert.doesNotMatch(freePlaces.answer,/кубок|анкх/i);
  delete tableValues.table0;
  assert.match((await call(base+"/proposal",tableTurn)).answer,/Какие предметы/);
  tableValues={};
  for(const [id,ru,de] of [
    ["grid","Перед нами железные прутья","Vor uns sind eiserne Stäbe"],
    ["ankh","Мы потянули за шнур и отпустили","Wir haben an der Schnur gezogen"],
    ["crystal","У кого-то светятся глаза","Wir sehen leuchtende Augen"],
    ["cup","Там вон жидкость бурлит","Da brodelt etwas"],
    ["knife","На потолке светятся точки","Über uns sind Punkte an der Decke"],
    ["book","Мы листали страницы","Wir haben die Seiten durchgeblättert"],
    ["elements","На стенах висят круглые штуки","An der Wand hängen runde Dinger"],
    ["tiles","Тут можно передвигать квадраты","Hier kann man Plättchen verschieben"],
    ["lid","Стол сам открылся","Der Tisch ist aufgegangen"],
    ["ritual-table","Остались пустые выемки","Hier sind noch freie Plätze"],
    ["tooth","В челюсти дырка","Da ist eine Lücke im Gebiss"]
  ]){
    for(const [lang,question] of [["ru",ru],["de",de]]){
      await pg.query("UPDATE krampus_radio_book SET language=$1",[lang]);
      const p=await call(base+"/proposal",{...turn,question});
      assert.equal(p.topicId,id,question);
      assert.doesNotMatch(p.answer,/анкх|ankh|ритуальный нож|ritualmesser|книга теней|buch der schatten|ключ|schlüssel|кубок|kelch/iu,question);
      if(id==="ankh"){assert.match(p.reason,/описала/);assert.match(p.answer,/подставк|Sockel/);}
    }
  }
  await pg.exec("UPDATE krampus_radio_book SET language='ru'");
  await t.test("Austrian phrasing selects the scene and respects negation, follow-ups and alerts",async()=>{
    await pg.query("UPDATE krampus_radio_book SET language='de'");
    const ask=question=>call(base+"/proposal",{...turn,question});
    for(const [question,id,expected] of [
      ["Da oben san lauter Sternderl. Wos mach ma jetzt damit?","knife",/Sternkarte/],
      ["Wir sehen an der Decke Sterne und wissen nimmer weiter.","knife",/Sternkarte/],
      ["Über uns san Sterndln, i kenn mi nimmer aus","knife",/Sternkarte/],
      ["Mir ham die Sternkarte, aber i weiß ned weiter","knife",/Sternkarte/],
      ["Wir ham am Seil zogn und dann losglassen","ankh",/Sockel/],
      ["Mir haben Seil sorgen und wieder loslassen. Wie geht's weiter?","ankh",/Wenn ihr.*Sockel/],
      ["Grad hamma am Schnürl gzogn und losglassen","ankh",/Sockel/],
      ["Bei der Maskn leuchten die Augen","crystal",/Maske|Zeichen|Augen/i],
      ["Aufm Tisch liegt a Buch und a Kelch","ritual-table",/Buch, Kelch/],
      ["Aufentisch liegt Abuch und Akech.","ritual-table",/Buch, Kelch/],
      ["Aufentisch liegt A-Buch und A-Kilch.","ritual-table",/Buch, Kelch/],
      ["Ich habe erst angefangen, aber ich verstehe nicht, wie ich in andere Zimmer gehen kann. Was soll ich jetzt machen?","grid",/Gitter|Stäbe/i],
      ["Ich sehe ein Kitter und sonst nichts.","grid",/rechten unteren Teil/i],
      ["Okay, ich sehe ein Pfeil und ich könnte ein Teil bewegen, aber ich komme nicht weiter.","grid",/Reihenfolge/],
      ["Neben dem Pfeil kann i des Stück verschieben.","grid",/Reihenfolge/],
      ["Bei den Runen sehe ich einen Pfeil und könnte ein Teil bewegen.","crystal",/Maske/],
      ["Beim Gitter samma angstanden, wie kumm ma da raus?","grid",/Gitter|Stäbe/i]
    ]){
      const p=await ask(question);
      assert.equal(p.topicId,id,question);assert.match(p.answer,expected,question);
    }
    tableValues={game:1,table0:1,table1:0,table2:1,table3:1,table4:1};
    for(const text of [
      "Also, wie gesagt, ich habe sehr viele Sociere Ecke aus dem Holz zu dem Tisch gebracht. Und es hat verschiedene Zeichen.",
      "Am Tisch liegen kleine Holzstücke mit verschiedenen Zeichen.",
      "We brought the wooden squares to the table. Each one has a symbol."
    ]){
      const hint=await ask(text);
      assert.equal(hint.topicId,"tiles",text);
      assert.doesNotMatch(hint.answer,/freie.*Plätze/i);assert.match(hint.answer,/Bären/);
    }
    assert.equal((await ask("Welche Plätze sind auf dem Tisch noch frei?")).topicId,"ritual-table");
    tableValues={};
    assert.doesNotMatch((await ask("Mir ham ned am Seil zogn")).answer,/Sockel/);
    for(const q of ["Nein, ich sehe nichts besonders.","Na, i seh nix Besonderes.","Я всё равно не выкупаю","Я всё ещё не понимаю","I still don’t get it","Ich verstehe es immer noch nicht","I kapier des trotzdem ned","Wir geht’s weiter.","Und wia geht’s weiter?","I kenn mi nimmer aus","Wos mach ma jetzt?"])assert.equal(isFollowUp(q),true,q);
    for(const q of ["Bitte hörts auf, i will aus dem Spiel raus","Ich will raus aus dem Raum","Bitte hört’s auf!","Bitte hört's auf, evil aus dem Spiel aus."])assert.equal(classify(q),"help",q);
    assert.equal(classify("Die Maskn sagt nix"),"fault");
    await pg.query("UPDATE krampus_radio_book SET language='ru'");
  });
  await t.test("all eleven scenes distinguish player shorthand and overlapping props",async()=>{
    const [{cards:book}]=(await pg.query("SELECT cards FROM krampus_radio_book WHERE game_id=$1",[game])).rows;
    for(const [text,expected] of [
      ["Da oben sind lauter Stände. Was machen wir jetzt damit?",true],
      ["Am Tisch sind lauter Stände.",false],["An der Decke sind Ständer.",false],
      ["An der Decke sind Stendln.",true],["Am Tisch liegt ein Stendel.",false],
      ["Da oben sind die Gitterstäbe neben den Stendeln.",false],["An der Decke sind keine Stendel.",false]
    ])assert.equal(Boolean(heardCeilingStars(text,book)),expected,text);
    assert.equal(book.length,11);
    for(const card of book)assert.ok(card.scene.split("\n").length>=4,card.id);
    const ask=question=>call(base+"/proposal",{...turn,question});
    for(const [id,q,match] of [
      ["book","На столе возле книги горит луч звезды",/других мест/],
      ["knife","Над головой огоньки, одни на потолке крупнее других",/карт|зв[её]зд/i],
      ["elements","У стены крутилки с римскими цифрами",/картин/i],
      ["tooth","Между клыками щель",/форм/],
      ["ankh","Я вижу у него просто дырку горле",/нащупать/],
      ["lid","Верхняя плита стола поехала вверх",/внутри/],
      ["tiles","Можно ли двигать эти плитки с рунами?",/порядок/],
      ["tiles","Мы нашли слова маски в книге, как расположить руны на странице?",/страниц/],
      ["tiles","Wir haben den Spruch der Maske im Buch gefunden. Wie ordnen wir die Runen an?",/страниц/],
      ["crystal","У лица горят глаза, ещё есть знак на лбу",/знак/],
      ["cup","У нас рецепт в книге, мы уже взвесили все ингредиенты",/первую цифру/],
      ["ritual-table","Уже четыре из пяти на столе, одно место осталось",/последнего|свободн/],
      ["grid","Один нижний прут шатается",/последовательност/]
    ]){
      const p=await ask(q);assert.equal(p.topicId,id,q);assert.match(p.answer,match,q);
    }
    for(const [q,expected] of [["Четыре уже стоят",/четыре диска/],["Код?",/цифры или буквы/],["А внизу пусто",/под каким предметом/i],["Сундук",/цифровой замок/]]){
      const p=await ask(q);assert.equal(p.clarifying,true,q);assert.match(p.answer,expected,q);
    }
    tableValues={game:1,mortar:1};
    assert.match((await ask("Мы уже взвесили все ингредиенты")).answer,/первую цифру/);
    tableValues={};
    const pending=await call(base+"/draft",{...turn,question:"Код?"});
    assert.equal((await ask("Mit Buchstaben")).topicId,null);
    await pg.query("UPDATE krampus_radio_draft SET started_at=now() WHERE id=$1",[pending.id]);
    assert.equal((await ask("Mit Buchstaben")).topicId,"knife");
    assert.equal((await ask("С цифрами")).topicId,"cup");
    assert.equal((await ask("Мы присмотрелись и теперь хорошо видно, что там именно цифры")).topicId,"cup");
    assert.equal((await ask("А как двигать руны?")).topicId,"tiles");
    await pg.query("DELETE FROM krampus_radio_draft WHERE id=$1",[pending.id]);
  });
  await t.test("a described opening advances the mouth hint without recording a pull",async()=>{
    const ask=question=>call(base+"/proposal",{...turn,question});
    for(const [language,question,expected] of [
      ["ru","я вижу у него просто дырку горле",/нащупать/],
      ["ru","У него в горле какое-то отверстие",/нащупать/],
      ["de","Hinten im Rachen ist ein Loch",/tastet/],
      ["en","I can see a hole in its throat",/feel/]
    ]){
      await pg.query("UPDATE krampus_radio_book SET language=$1",[language]);
      const hint=await ask(question);
      assert.equal(hint.topicId,"ankh");assert.equal(hint.level,1);assert.match(hint.answer,expected);
      assert.doesNotMatch(hint.answer,/анкх|ankh|зуб|zahn|tooth/i);
    }
    await pg.exec("UPDATE krampus_radio_book SET language='ru'");
    assert.equal((await ask("Я не вижу дырки в горле")).level,0);
    assert.equal((await ask("У медведя дырка в челюсти")).topicId,"tooth");
    assert.equal((await ask("В столе отверстие")).topicId,"ritual-table");
    for(const text of ["У друга дырка в горле","There's a hole in my throat","Ich habe ein Loch in meinem Hals"])
      assert.equal(classify(text),"help");
    assert.match((await ask("В горле дырка. Мы уже потянули за верёвку.")).answer,/подставк/);
    tableValues={game:1,rope:1};
    assert.match((await ask("Я вижу дырку в горле")).answer,/подставк/);
    // Keep this test's simulated pull out of subsequent independent fixtures.
    tableValues={};await pg.query("DELETE FROM krampus_radio_action WHERE session_id=$1 AND action='pulledRope'",[session]);
  });
  assert.doesNotMatch((await call(base+"/proposal",{...turn,question:"Мы ещё не потянули за шнур"})).reason||"",/описала выполненное/);
  tableValues={game:1,mask:1};
  const maskTurn={...turn,question:"Что делать с маской?"};
  const heard=await call(base+"/proposal",{...turn,question:"Мы уже услышали слова у маски. А дальше?"});
  assert.match(heard.answer,/сопоставить услышанные слова/);
  assert.doesNotMatch(heard.answer,/прислушайтесь/iu);
  const mask=await call(base+"/proposal",maskTurn);
  assert.match(mask.answer,/Прислушайтесь/);
  staleSensors=true;
  const staleMask=await call(base+"/proposal",maskTurn);
  assert.match(staleMask.answer,/масок/);
  staleSensors=false;
  const maskKey=hashAudio("sha256").update(JSON.stringify([mask.answer,"ru","winter",voiceProfile.version,null])).digest("hex");
  await pg.query("INSERT INTO krampus_radio_audio VALUES($1,$2,'audio/mpeg') ON CONFLICT DO NOTHING",[maskKey,Buffer.from("fixture")]);
  const maskDraft=await call(base+"/draft",{...maskTurn,tableReading:mask.tableReading,answer:mask.answer});
  if(!real){
    tableValues.plate2Move=1;
    await call(base+"/"+maskDraft.id+"/send",{});
    assert.equal(deliveries.pop(),maskDraft.id);
    await call("/agent-radio/"+maskDraft.id+"/claim",{});
    tableValues.mask=0;
    await call("/agent-radio/"+maskDraft.id+"/start",{},409);
    assert.equal((await call(base+"/"+maskDraft.id+"/status")).status,"expired");
  }
  tableValues.mask=0;
  await call(base+"/draft",{...maskTurn,tableReading:mask.tableReading,answer:mask.answer},409);
  for(const [question,values,expected] of [
    ["Диски стихий",{plate1Home:1,plate2Home:1,plate3Home:1,plate4Home:1},/звёздное небо/],
    ["Как решить пятнашки?",{puzzle15:428},/сундук/],
    ["Как решить пятнашки?",{puzzle15:429},/порядок этих знаков|подставку медведя|маск/],
    ["Что делать со ступой?",{mortar:1},/название/],
    ["Где зуб медведя?",{bearItem:1},/ножке стола/],
    ["Что с верёвкой?",{rope:1},/подставк/],
    ["Что с медведем?",{bearHead:201,ir:1},/пасти/],
    ["Что с крышкой?",{tableTop:1,tableBottom:0},/открылось/]
  ]){
    tableValues={game:1,...values};
    const hint=await call(base+"/proposal",{...turn,question});
    assert.match(hint.answer,expected,question);assert.ok(hint.reason);
  }
  // Record a pull between questions, using the same writer as the background observer.
  const {observeKrampus}=await import("../src/krampus-progress.js");
  sampleTime=new Date().toISOString();
  const pull={success:true,result:{updatedAt:sampleTime,stale:false,values:{game:1,rope:1}}};
  await observeKrampus(pg,room,session,pull);
  await observeKrampus(pg,room,session,pull);
  tableValues={game:1,rope:0,bearHead:245};
  const afterRelease=await call(base+"/proposal",{...turn,question:"Что с верёвкой?",level:2});
  assert.match(afterRelease.reason,/уже зафиксировано/);
  assert.doesNotMatch(afterRelease.answer,/потяните/i);
  assert.equal((await pg.query("SELECT action FROM krampus_radio_action WHERE session_id=$1",[session])).rows.length,1);
  await t.test("a follow-up refers to the last played hint within the same stage",async()=>{
    const rope=await call(base+"/draft",{...turn,question:"Мы потянули за верёвку"});
    await pg.query("UPDATE krampus_radio_draft SET status='finished',started_at=now() WHERE id=$1",[rope.id]);
    const unheard=await call(base+"/draft",{...turn,question:"Что с решёткой?"});
    const next=await call(base+"/proposal",{...turn,question:"А что дальше?"});
    assert.equal(next.topicId,"ankh");assert.match(next.answer,/подставк/);
    assert.equal((await call(base+"/proposal",{...turn,question:"Nein, ich sehe nichts besonders."})).topicId,"ankh");
    await call(base+"/"+unheard.id+"/reject",{});
    assert.equal((await call(base+"/proposal",{...turn,question:"Мы смотрели на решётку. Что делать с маской?"})).topicId,"crystal");
    await pg.query("UPDATE krampus_radio_draft SET started_at=now()-interval '6 minutes' WHERE id=$1",[rope.id]);
    assert.equal((await call(base+"/proposal",{...turn,question:"А что дальше?"})).topicId,"ankh");
  });
  await t.test("the conversation journal preserves original and corrected words, and only heard answers",async()=>{
    await pg.query("INSERT INTO krampus_radio_utterance(question_key,session_id,original,language,kind) VALUES($1,$2,'Ich sehe ein Kitter.','de','question')",[questionKey,session]);
    await call(base+"/correction",{session,key:questionKey,text:"Ich sehe ein Gitter."});
    for(const answer of ["Nur am Bedienpult.","Schaut unten rechts."]){
      const key=hashAudio("sha256").update(JSON.stringify([answer,"ru","winter",voiceProfile.version,null])).digest("hex");
      await pg.query("INSERT INTO krampus_radio_audio VALUES($1,$2,'audio/mpeg') ON CONFLICT DO NOTHING",[key,Buffer.from("fixture")]);
    }
    const rejected=await call(base+"/draft",{...turn,question:"Ich sehe ein Gitter.",answer:"Nur am Bedienpult."});
    await call(base+"/"+rejected.id+"/reject",{});
    const played=await call(base+"/draft",{...turn,question:"Ich sehe ein Gitter.",answer:"Schaut unten rechts."});
    await pg.query("UPDATE krampus_radio_draft SET status='error',started_at=now() WHERE id=$1",[played.id]);
    const journal=await liveDialogue(pg,session);
    assert.ok(journal.some(e=>e.original==="Ich sehe ein Kitter."&&e.text==="Ich sehe ein Gitter."));
    assert.ok(journal.some(e=>e.text==="Schaut unten rechts."&&e.delivery==="interrupted"));
    assert.ok(!journal.some(e=>e.text==="Nur am Bedienpult."));
    assert.deepEqual(await liveDialogue(pg,crypto.randomUUID()),[]);
    await pg.query("DELETE FROM krampus_radio_draft WHERE id=$1",[played.id]);
    tableValues={game:1,rope:0};
    const mismatch=await call(base+"/proposal",{...turn,question:"Wir halten das Seil fest."},409);
    assert.match(mismatch.error,/halten das Seil.*отпущена/);
  });
  const nextSession=crypto.randomUUID();
  await pg.query("INSERT INTO sessions(id,game_id,room_id,status) VALUES($1,$2,$3,'RUNNING')",[nextSession,game,room]);
  await call(base+"/stage",{session:nextSession,puzzle:"ankh"});
  const nextTurn={session:nextSession,puzzle:"ankh",epoch:1,question:"Что с верёвкой?",level:2};
  tableValues.ropePullAgeMs=20000; // Latched by Arduino in the previous session.
  sampleTime=new Date().toISOString();
  assert.match((await call(base+"/proposal",nextTurn)).answer,/Потяните/i);
  tableValues.ropePullAgeMs=0; // A confirmed new pull already released before polling.
  sampleTime=new Date(Date.now()+1).toISOString();
  assert.match((await call(base+"/proposal",nextTurn)).reason,/уже зафиксировано/);
  await pg.query("DELETE FROM sessions WHERE id=$1",[nextSession]);
  sampleTime=undefined;
  tableValues={game:0,start:1};await call(base+"/proposal",maskTurn,409);
  tableValues={tableTop:1,tableBottom:1};await call(base+"/proposal",{...turn,question:"Что с крышкой?"},409);
  tableValues={};
  for(const question of ["Нужна подсказка","Мы застряли","Помогите нам","Маска или решётка?","Wir brauchen Hilfe"]){
    const p=await call(base+"/proposal",{...turn,question});
    assert.equal(p.clarifying,true,question);assert.match(p.answer,/сейчас видите/);
  }
  for(const [question,topic] of [["С маской","crystal"],["Gitter","grid"],["hallo wir brauchen hilfe, wie kommen wir aus dem gitter aus","grid"],["wir brauchen hilfe wie kommen wir aus dem gitter aus","grid"],["wie komme ich aus der gitter aus","grid"],["Помогите с решёткой","grid"]]){
    const p=await call(base+"/proposal",{...turn,question});assert.equal(p.topicId,topic);assert.equal(p.clarifying,false);
  }
  for(const question of ["Hallo wir brauchen Hilfe, wie kommen wir aus dem Gitter aus, wir bekommen keine Luft","Hallo wir brauchen Hilfe, die Maske ist kaputt","Hallo wir brauchen Hilfe, wie kommt der Krankenwagen zum Gitter","Остановите игру","Помогите с маской, прекратите игру","Помогите с маской, она не работает"])await call(base+"/proposal",{...turn,question},409);
  await pg.query("UPDATE krampus_radio_state SET puzzle=null WHERE session_id=$1",[session]);
  const clarificationDraft=await call(base+"/draft",{...turn,question:"Помогите, пожалуйста"});
  assert.match(clarificationDraft.answer,/сейчас видите/);
  assert.equal((await call(base+"/"+clarificationDraft.id+"/status")).status,"draft");
  await pg.exec("UPDATE krampus_radio_book SET language='de'");
  const gridQuestion="hallo wir brauchen hilfe, wie kommen wir aus dem gitter aus";
  const gridDraft=await call(base+"/draft",{...turn,question:gridQuestion});
  assert.match(gridDraft.answer,/Gitter/i);
  assert.equal((await call(base+"/"+gridDraft.id+"/status")).status,"draft");
  assert.equal(deliveries.length,0);
  const german=await call(base+"/draft",{...turn,question:"Wir brauchen Hilfe"});
  assert.match(german.answer,/Was seht ihr/);
  await pg.exec("UPDATE krampus_radio_book SET language='ru'");
  await pg.query("UPDATE krampus_radio_state SET puzzle='crystal' WHERE session_id=$1",[session]);
  const scopeDraft=await call(base+"/draft",{...turn,question:"Gitter"});
  assert.equal((await call(base+"/"+scopeDraft.id+"/status")).status,"draft");
  const tap=await call(base+"/listen",{session});
  await call("/krampus-radio/recording",{ticket:tap.ticket});
  assert.equal((await call(base+"/"+scopeDraft.id+"/status")).status,"draft");
  await call("/krampus-radio/question",{ticket:tap.ticket,data:"",cancel:true});
  assert.equal((await call(base+"/"+scopeDraft.id+"/status")).status,"draft");
  const valid=await call(base+"/listen",{session});
  const nativeFetch=globalThis.fetch;
  const speech=t.mock.method(globalThis,"fetch",(url,opts)=>String(url).endsWith("/hear/auto")
    ?Promise.resolve(Response.json({text:"Мы нашли маску",language:"ru",unclear:false})):nativeFetch(url,opts));
  try{await call("/krampus-radio/question",{ticket:valid.ticket,data:"AAAA"});}finally{speech.mock.restore();}
  assert.equal((await call(base+"/"+scopeDraft.id+"/status")).status,"expired");
  if(real){
    for(let i=0;i<2;i++){
      const {ticket}=await call(base+"/listen",{session});
      const data=(await readFile(process.env.RADIO_TEST_AUDIO)).toString("base64");
      const ts=performance.now();await call("/krampus-radio/question",{ticket,data});
      const state=await call(base+"/session/"+session);
      console.log("ASR ms",Math.round(performance.now()-ts),state.question);
      assert.match(state.question.text,/маск/);await call("/krampus-radio/question",{ticket,data},410);
    }
  }else{
    const b=(await pg.query("SELECT cards FROM krampus_radio_book")).rows[0];
    const hint=b.cards[0].levels.ru[0];
    const {createHash}=await import("node:crypto");
    const key=createHash("sha256").update(JSON.stringify([hint,"ru","winter",voiceProfile.version,null])).digest("hex");
    await pg.query("INSERT INTO krampus_radio_audio VALUES($1,$2,'audio/mpeg') ON CONFLICT DO NOTHING",[key,Buffer.from("fixture")]);
  }
  const input={session,puzzle:"crystal",epoch:1,question,level:0};
  const ts=performance.now(),d=await call(base+"/draft",input);
  console.log("Audio preparation ms",Math.round(performance.now()-ts));
  assert.equal(deliveries.length,0);assert.match(d.answer,/масок/);
  const preview=await fetch(origin+"/api"+base+"/"+d.id+"/audio");assert.equal(preview.status,200);assert.ok((await preview.arrayBuffer()).byteLength);
  const sent=performance.now();
  await Promise.all([call(base+"/"+d.id+"/send",{}),call(base+"/"+d.id+"/send",{},409)]);
  assert.deepEqual(deliveries,[d.id]);
  if(real){
    let onset;
    for(let i=0;i<230;i++){
      if(process.env.RADIO_TEST_PCM&&!onset){
        const pcm=await readFile(process.env.RADIO_TEST_PCM).catch(()=>Buffer.alloc(0));
        for(let j=0;j+1<pcm.length;j+=2){
          if(Math.abs(pcm.readInt16LE(j))>250){onset=performance.now()-sent;console.log("Virtual device first speech ms",Math.round(onset));break;}
        }
      }
      const {status}=await call(base+"/"+d.id+"/status");
      if(status==="finished")break;
      assert.notEqual(status,"error");await new Promise(r=>setTimeout(r,100));
    }
    assert.equal((await call(base+"/"+d.id+"/status")).status,"finished");
    console.log("Send to player completion ms",Math.round(performance.now()-sent));
    const beforeEdit=Number((await pg.query("SELECT count(*) n FROM krampus_radio_audio")).rows[0].n);
    const edit=await call(base+"/draft",{...input,answer:"Посмотрите на маску."});
    assert.notEqual(edit.answer,d.answer);
    const count=(await pg.query("SELECT count(*) n FROM krampus_radio_audio")).rows[0].n;
    assert.equal(Number(count),beforeEdit+1);
  }else{
    await call("/agent-radio/"+d.id+"/claim",{});await call("/agent-radio/"+d.id+"/claim",{},409);
    await call("/agent-radio/"+d.id+"/start",{});await call("/agent-radio/"+d.id+"/finish",{});
  }
  if(!real){
    assert.equal((await call(base+"/session/"+session)).replay.id,d.id);
    const repeated=await call(base+"/"+d.id+"/repeat",{session});
    assert.ok(repeated.ok);assert.notEqual(repeated.id,d.id);
    await call(base+"/"+d.id+"/repeat",{session},409);
    const copy=await fetch(origin+"/api"+base+"/"+repeated.id+"/audio");
    const original=await fetch(origin+"/api"+base+"/"+d.id+"/audio");
    assert.deepEqual(Buffer.from(await copy.arrayBuffer()),Buffer.from(await original.arrayBuffer()));
    for(const action of ["claim","start","finish"])await call("/agent-radio/"+repeated.id+"/"+action,{});
    assert.equal((await call(base+"/session/"+session)).replay.id,repeated.id);
    await call(base+"/"+d.id+"/repeat",{session},409);
    await call(base+"/"+repeated.id+"/repeat",{session:crypto.randomUUID()},409);
  }
  const discarded=await call(base+"/draft",input);
  await call(base+"/"+discarded.id+"/reject",{});await call(base+"/"+discarded.id+"/send",{},409);
  const expired=await call(base+"/draft",input);
  await pg.query("UPDATE krampus_radio_draft SET expires=now()-interval '1 second' WHERE id=$1",[expired.id]);
  await call(base+"/"+expired.id+"/send",{},409);
  if(!real){
    online=false;
    const disconnected=await call(base+"/draft",input);
    assert.equal((await call(base+"/"+disconnected.id+"/send",{})).ok,false);
    assert.equal((await call(base+"/"+disconnected.id+"/status")).status,"error");
    online=true;
    await call(base+"/"+disconnected.id+"/send",{},409);
    const prevSpeech=process.env.KRAMPUS_SPEECH_URL;
    try{
      process.env.KRAMPUS_SPEECH_URL="http://127.0.0.1:1";
      const existing=(await call(base+"/session/"+session)).question;
      const listen=await call(base+"/listen",{session});
      assert.equal((await call("/krampus-radio/question",{ticket:listen.ticket,data:"AAAA"})).ignored,true);
      assert.deepEqual((await call(base+"/session/"+session)).question,existing);
      await call(base+"/draft",{...input,answer:"Новая запись для проверки отказа."},503);
      await call(base+"/draft",{...input,level:2});
    }finally{if(prevSpeech)process.env.KRAMPUS_SPEECH_URL=prevSpeech;else delete process.env.KRAMPUS_SPEECH_URL;}
    const unconfirmed=await call(base+"/draft",{...input,level:2});
    const repeated=await call(base+"/draft",{session,puzzle:"crystal",epoch:1,question});
    assert.equal(repeated.level,1);
    await call(base+"/"+unconfirmed.id+"/send",{});
    await call("/agent-radio/"+unconfirmed.id+"/claim",{});
    await call(base+"/stage",{session,puzzle:"grid"});
    await call("/agent-radio/"+unconfirmed.id+"/start",{},409);
    assert.equal((await call(base+"/"+unconfirmed.id+"/status")).status,"expired");
    await call(base+"/stage",{session,puzzle:"crystal"});
    input.epoch=3;
  }
  const stale=await call(base+"/draft",input);await call(base+"/stage",{session,puzzle:null});await call(base+"/"+stale.id+"/send",{},409);
  assert.equal((await call(base+"/"+stale.id+"/status")).status,"expired");
  await call(base+"/stage",{session,puzzle:"crystal"});
  const old=await call(base+"/draft",{...input,epoch:input.epoch+2});
  await pg.exec("UPDATE sessions SET status='FINISHED'");await call(base+"/"+old.id+"/send",{},409);
  await call("/krampus-radio/channel",{channel:first.channel},410);
  assert.equal(classify("Маска не работает"),"fault");assert.equal(classify("Остановите игру"),"help");assert.equal(classify(""),"unclear");
});

test("operator intervention has priority over ordinary hints in both game languages",()=>{
  for(const text of ["Помогите нам","Остановите игру, пожалуйста","Мне плохо","Bitte aufhören","Wir brauchen Hilfe","Stopp"])assert.equal(classify(text),"help",text);
  for(const text of ["Маска не срабатывает","Die Maske ist kaputt","Die Maske spricht nicht"])assert.equal(classify(text),"fault",text);
});
