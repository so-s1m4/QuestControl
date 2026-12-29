import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import express from "express";
import argon2 from "argon2";
import {encode,decode} from "../src/backup/archive.js";
import {collectState,materialize,validateState} from "../src/backup/state.js";
import {registerBackups} from "../src/backup/routes.js";
import {wizard} from "../src/backup/recovery.js";
import {assertIdle} from "../src/backup/database.js";

const password="fixture only / test password";
async function fixture(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"qc-test-"));
  t.after(()=>fs.rm(dir,{force:true,recursive:true}));
  return dir;
}
async function host(t,app) {
  const server=await new Promise(resolve=>{
    const http=app.listen(0,"127.0.0.1",()=>resolve(http));
  });
  t.after(()=>server.close());
  return "http://127.0.0.1:"+server.address().port;
}

test("QCB authenticates header, large binary payloads, empty streams and final tag",async t=>{
  const dir=await fixture(t);
  const bytes=crypto.randomBytes(2**20+37);
  const payload=[Buffer.from(JSON.stringify({secret:"never plaintext"})),Buffer.alloc(0),bytes,Buffer.from("\n\t\\."),Buffer.alloc(0)];
  const file=path.join(dir,"copy.qcb");
  await encode(file,password,payload);
  const archive=await fs.readFile(file);
  assert.equal(archive.includes("never plaintext"),false);
  assert.equal((await fs.stat(file)).mode&0o077,0);
  await decode(file,password,async (manifest,it)=>{
    assert.equal(manifest.secret,"never plaintext");
    for (const chunk of payload.slice(1)) assert.deepEqual((await it.next()).value,chunk);
  });
  const consume=()=>assert.fail("unauthenticated data released");
  await assert.rejects(decode(file,password+"!",consume),/AUTH_FAILED/);
  for (const offset of [7,24,1000,archive.length-1]) {
    const bad=Buffer.from(archive);
    bad[offset]^=1;
    await fs.writeFile(file,bad);
    await assert.rejects(decode(file,password,consume),/AUTH_FAILED/);
  }
  await fs.writeFile(file,archive.subarray(0,-10));
  await assert.rejects(decode(file,password,consume),/AUTH_FAILED/);
  await assert.rejects(encode(file,"short",payload),/PASSWORD_LENGTH/);
});

test("only portable secrets and durable Redis keys are in a backup",async()=>{
  const env={JWT_ACCESS_SECRET:"source",JWT_REFRESH_SECRET:"refresh",DATABASE_URL:"private",
    TELEGRAM_BOT_TOKEN:"bot",PSEUDONYMIZATION_SECRET:"pseudonym",PATH:"untrusted"};
  const redis={scan:async(_,__,pattern)=>["0",pattern.startsWith("agent")?["agent-token:pi"]:["vr-catalog:games"]],
    get:async()=>"b".repeat(64),hgetall:async()=>({game:"name"})};
  const state=await collectState(redis,env);
  assert.deepEqual(state.env,{TELEGRAM_BOT_TOKEN:"bot",PSEUDONYMIZATION_SECRET:"pseudonym"});
  assert.equal(state.key,crypto.createHash("sha256").update("source").digest("hex"));
  assert.throws(()=>validateState({...state,env:{NODE_OPTIONS:"anything"}}));
  assert.throws(()=>validateState({...state,redis:{"vr-monitor:headers":"credentials"}}));
  const target={JWT_ACCESS_SECRET:"target",QC_DEDICATED_REDIS:"yes"};
  const actions=[];
  const tx={set:(...args)=>actions.push(args),hset:(...args)=>actions.push(args),
    del:()=>{},exec:async()=>[[null,"OK"]]};
  await materialize({...state,generation:"new"},{...redis,multi:()=>tx,set:async()=>{}},target);
  assert.equal(actions.length,2);
  assert.equal(target.JWT_ACCESS_SECRET,"target");
  assert.equal(target.QC_SETTINGS_KEY,state.key);
  assert.equal(target.TELEGRAM_BOT_TOKEN,"bot");
});

test("ordinary login is insufficient for backup access and history paths are constrained",async t=>{
  const dir=await fixture(t);
  const app=express();
  app.use(express.json());
  const hash=await argon2.hash(password);
  const db={query:async()=>({rows:[{password_hash:hash}]})};
  const auth=(req,res,next)=>{req.user={sub:"test",role:req.get("x-role")};next();};
  const events=[];
  registerBackups(app,{db,auth,env:{QC_BACKUP_DIR:dir},audit:async(_,event)=>events.push(event)});
  const url=await host(t,app);
  const post=(body,role="OWNER")=>fetch(url+"/backups/download",{method:"POST",
    headers:{"x-role":role,"content-type":"application/json"},body:JSON.stringify(body)});
  assert.equal((await post({password},"ADMIN")).status,403);
  assert.equal((await post({password:"invalid"})).status,403);
  assert.equal((await post({password,archivePassword:password})).status,400);
  assert.equal((await post({password,name:"../secret"})).status,404);
  const name="daily-2026-01-01.qcb";
  await fs.writeFile(path.join(dir,name),"test");
  const response=await post({password,name});
  assert.equal(await response.text(),"test");
  assert.match(response.headers.get("cache-control"),/no-store/);
  assert.deepEqual(events,["backup.denied","backup.download"]);
});

test("recovery requires setup code, preview and explicit approval",async t=>{
  const dir=await fixture(t);
  const code="a".repeat(48);
  const url=await host(t,wizard({},dir,code));
  const post=(route,body,token=code)=>fetch(url+"/"+route,{method:"POST",headers:{"X-Setup-Code":token,
    "Content-Type":route==="upload"?"application/octet-stream":"application/json"},body});
  assert.equal((await post("upload","abc","invalid")).status,403);
  const {id}=await (await post("upload","abc")).json();
  assert.ok(id);
  assert.equal((await (await post("apply",JSON.stringify({id,password,replace:true}))).json()).error,"CONFIRM_REQUIRED");
  assert.equal((await (await post("preview",JSON.stringify({id:"old",password}))).json()).error,"EXPIRED");
});

test("recovery is refused for running rooms, VR logs or fresh VR snapshots",async()=>{
  await assert.rejects(assertIdle({query:async sql=>{
    assert.match(sql,/RUNNING.*PAUSED.*vr_session_logs.*ACTIVE/);
    return {rowCount:1};
  }},{}),/ACTIVE_GAME/);
  await assert.rejects(assertIdle({query:async()=>({rows:[{id:"id"}]})},{get:async()=>'{"active":[{}]}'}),/ACTIVE_GAME/);
});
