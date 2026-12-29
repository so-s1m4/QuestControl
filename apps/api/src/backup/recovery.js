// Separate process, never mounted on the normal public API.
import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import path from "node:path";
import fs from "node:fs/promises";
import {createWriteStream} from "node:fs";
import {fileURLToPath,pathToFileURL} from "node:url";
import {pipeline} from "node:stream/promises";
import crypto from "node:crypto";
import pg from "pg";
import Redis from "ioredis";
import {check,maxArchive,checkPassword} from "./archive.js";
import {inspectBackup,restoreBackup,assertIdle} from "./database.js";
import {startRestored} from "./state.js";

export function wizard(deps,directory,token) {
  check(/^[0-9a-f]{48}$/.test(token),"INVALID_SETUP_CODE");
  const app=express();
  app.use(helmet({contentSecurityPolicy:{directives:{upgradeInsecureRequests:null}}}));
  app.use((_req,res,next)=>{res.set("Cache-Control","no-store");next();});
  for (const asset of ["restore.html","restore.js"]) {
    app.get(asset==="restore.html"?"/":"/restore.js",(_req,res)=>
      res.sendFile(fileURLToPath(new URL(asset,import.meta.url))));
  }
  let pending=null, busy=false, completed=false;
  async function clear() {
    if (!pending) return;
    const {file,timer}=pending;
    pending=null;
    clearTimeout(timer);
    await fs.rm(file,{force:true});
  }
  app.use(rateLimit({limit:40,windowMs:15*60000}));
  app.use((req,res,next)=>{
    const code=req.get("x-setup-code")||"";
    if (!/^[0-9a-f]{48}$/.test(code)||!crypto.timingSafeEqual(Buffer.from(token),Buffer.from(code))) return res.sendStatus(403);
    if (req.method==="GET" && req.path==="/ready") return res.sendStatus(completed && !busy ? 200 : 409);
    if (busy||completed) return res.status(409).json({error:completed?"DONE":"BUSY"});
    next();
  });
  app.use(express.json({limit:"4kb"}));
  function step(fn) {
    return async (req,res)=>{
      if (busy||completed) return res.status(409).json({error:"BUSY"});
      busy=true;
      try { res.json(await fn(req)); }
      catch (err) {
        console.warn("Recovery step failed",err.backupCode||err.code||"FAILED");
        res.status(400).json({error:err.backupCode||"FAILED"});
      } finally { busy=false; }
    };
  }
  app.post("/upload",step(async req=>{
    check(req.is("application/octet-stream") && Number(req.get("content-length"))<=maxArchive,"ARCHIVE_LIMIT");
    await clear();
    const id=crypto.randomUUID();
    const file=path.join(directory,"upload-"+id+".partial");
    try {
      await pipeline(req,createWriteStream(file,{flags:"wx",mode:0o600}));
      const timer=setInterval(()=>{
        if (!busy && pending?.id===id && Date.now()>pending.expiry) void clear().catch(()=>{});
      },30000).unref();
      pending={id,file,timer,expiry:Date.now()+30*60000};
      return {id};
    } catch (e) { await fs.rm(file,{force:true}); throw e; }
  }));
  function match(req) {
    check(pending && pending.id===req.body?.id && Date.now()<pending.expiry,"EXPIRED");
    checkPassword(req.body.password);
    return pending.file;
  }
  app.post("/preview",step(async req=>{
    const file=match(req);
    const info=await inspectBackup(deps.db,file,req.body.password);
    check(info.owners>0,"NO_OWNER");
    pending.confirm=crypto.randomUUID();
    return {...info,confirm:pending.confirm};
  }));
  app.post("/apply",step(async req=>{
    const file=match(req);
    check(pending.confirm && req.body.confirm===pending.confirm && req.body.replace===true,"CONFIRM_REQUIRED");
    const result=await restoreBackup(deps,file,req.body.password,directory);
    completed=true;
    await clear();
    return result;
  }));
  return app;
}

async function main(env) {
  const cmd=process.argv[2];
  if (cmd==="materialize") {
    await startRestored(env);
    return;
  }
  const db=new pg.Pool({connectionString:env.DATABASE_URL});
  const redis=new Redis(env.REDIS_URL,{maxRetriesPerRequest:2});
  if (cmd==="idle") {
    try { await assertIdle(db,redis); }
    finally { redis.disconnect(); await db.end(); }
    return;
  }
  check(cmd==="serve" && env.QC_DEDICATED_REDIS==="yes");
  const dir=env.QC_BACKUP_DIR;
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  for(const name of await fs.readdir(dir)) {
    if (/^upload-[0-9a-f-]{36}\.partial$/.test(name)) await fs.rm(path.join(dir,name));
  }
  const app=wizard({db,redis,env},dir,env.QC_SETUP_CODE);
  const server=app.listen(17890,env.QC_WIZARD_BIND||"127.0.0.1");
  server.requestTimeout=30*60*1000;
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  main(process.env).catch(e=>{ console.error("Recovery unavailable",e.backupCode||e.code||"FAILED");process.exit(1); });
}
