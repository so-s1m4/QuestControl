import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import argon2 from "argon2";
import rateLimit from "express-rate-limit";
import {checkPassword} from "./archive.js";
import {exportBackup,inspectBackup} from "./database.js";

const dailyName=/^daily-\d{4}-\d{2}-\d{2}\.qcb$/;
async function history(directory) {
  if (!directory) return [];
  const names=(await fs.readdir(directory,{withFileTypes:true}))
    .filter(e=>e.isFile() && dailyName.test(e.name)).map(e=>e.name).sort().reverse();
  return Promise.all(names.map(async name=>({name,size:(await fs.stat(path.join(directory,name))).size})));
}

export async function dailyBackup(deps, directory, password, now=new Date()) {
  await fs.mkdir(directory,{recursive:true,mode:0o700});
  const name="daily-"+now.toISOString().slice(0,10)+".qcb";
  const list=await history(directory);
  if (list.some(item=>item.name===name)) return;
  const file=path.join(directory,name);
  await exportBackup(deps,file,password);
  try { await inspectBackup(deps.db,file,password); }
  catch (error) { await fs.rm(file,{force:true}); throw error; }
  for (const old of list.slice(29)) await fs.unlink(path.join(directory,old.name));
}

export function registerBackups(app,{db,redis,auth,audit,env=process.env}) {
  const deps={db,redis,env};
  const directory=env.QC_BACKUP_DIR;
  let scheduled=Boolean(directory && env.QC_DAILY_PASSWORD);
  let busy=false, failed=false;
  if (scheduled) {
    try { checkPassword(env.QC_DAILY_PASSWORD); }
    catch {
      console.error("Daily backups disabled: invalid password length");
      scheduled=false;
      failed=true;
    }
  }
  async function daily() {
    if (busy || new Date().getUTCHours()<2) return;
    busy=true;
    try {
      await dailyBackup(deps,directory,env.QC_DAILY_PASSWORD);
      failed=false;
    } catch (e) {
      failed=true;
      console.error("Daily backup failed",e.backupCode||e.code||"FAILED");
    } finally { busy=false; }
  }
  if (scheduled) {
    setInterval(daily,15*60*1000).unref();
    setTimeout(daily,60000).unref();
  }

  async function owner(req,res,next) {
    res.set("Cache-Control","private, no-store");
    if (req.user?.role!=="OWNER") return res.sendStatus(403);
    try {
      const row=(await db.query("SELECT password_hash FROM users u JOIN roles r ON r.id=u.role_id "+
        "WHERE u.id=$1 AND u.is_active AND u.deleted_at IS NULL AND r.name='OWNER'",[req.user.sub])).rows[0];
      if (!row) return res.sendStatus(403);
      res.locals.hash=row.password_hash;
      next();
    } catch { res.sendStatus(503); }
  }
  app.get("/backups",auth,owner,async(req,res)=>{
    try {
      res.json({scheduled,failed,busy,go2rtc:Boolean(env.QC_GO2RTC_FILE),files:await history(directory)});
    } catch { res.status(503).json({error:"BACKUP_STORAGE"}); }
  });
  const attempts=rateLimit({windowMs:15*60000,limit:8,standardHeaders:true,legacyHeaders:false,
    keyGenerator:req=>req.user.sub});
  app.post("/backups/download",auth,owner,attempts,async(req,res)=>{
    let temp,locked=false;
    try {
      const {password,archivePassword,name}=req.body||{};
      if (typeof password!=="string" || !password || password.length>512 ||
          !await argon2.verify(res.locals.hash,password)) {
        await audit(req,"backup.denied","backup",null);
        return res.status(403).json({error:"PASSWORD_INVALID"});
      }
      let file,filename;
      if (name!==undefined) {
        if (!directory || typeof name!=="string" || !dailyName.test(name) ||
          !(await history(directory)).some(f=>f.name===name)) return res.sendStatus(404);
        filename=name;
        file=path.join(directory,name);
      } else {
        checkPassword(archivePassword);
        if (password===archivePassword) return res.status(400).json({error:"PASSWORD_REUSE"});
        if (busy) return res.status(409).json({error:"BACKUP_BUSY"});
        busy=locked=true;
        temp=await fs.mkdtemp(path.join(os.tmpdir(),"qc-export-"));
        filename="QuestControl-"+new Date().toISOString().replaceAll(":","-").slice(0,19)+"Z.qcb";
        file=path.join(temp,filename);
        await exportBackup(deps,file,archivePassword);
        await inspectBackup(db,file,archivePassword);
      }
      await audit(req,"backup.download","backup",null,null,{filename});
      res.set("Content-Type","application/octet-stream");
      await new Promise((resolve,reject)=>res.download(file,filename,err=>err?reject(err):resolve()));
    } catch (err) {
      if (!res.headersSent && !res.destroyed) {
        res.status(err.backupCode==="PASSWORD_LENGTH"?400:500).json({error:err.backupCode||"BACKUP_FAILED"});
      } else res.destroy();
    } finally {
      if (locked) busy=false;
      if (temp) await fs.rm(temp,{recursive:true,force:true}).catch(()=>{});
    }
  });
}
