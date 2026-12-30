import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import fs from "node:fs/promises";
import crypto from "node:crypto";
import os from "node:os";
import {runMigrations} from "../src/migrator.js";
import {exportBackup,inspectBackup,restoreBackup} from "../src/backup/database.js";
import {loadState,settingsKey} from "../src/backup/state.js";
import {encode,decode} from "../src/backup/archive.js";
import {dailyBackup} from "../src/backup/routes.js";

// Opt in on a local development cluster with CREATEDB. Never touches an
// existing application database or Redis. Uses a new randomly named DB.
const url=process.env.QC_TEST_POSTGRES;
test("PostgreSQL 16 recovery preserves binary data and circular references, rolls back a failed COPY and supports undo",
  {skip:!url,timeout:120000},async t=>{
  const endpoint=new URL(url);
  assert.ok(["localhost","127.0.0.1","[::1]"].includes(endpoint.hostname));
  const admin=new pg.Client({connectionString:url});
  await admin.connect();
  const name="qc_test_"+crypto.randomBytes(10).toString("hex");
  await admin.query("CREATE DATABASE "+name);
  endpoint.pathname="/"+name;
  const db=new pg.Pool({connectionString:endpoint.href});
  const dir=await fs.mkdtemp(os.tmpdir()+"/qc-db-");
  t.after(async()=>{
    await db.end();
    await admin.query("DROP DATABASE "+name);
    await admin.end();
    await fs.rm(dir,{recursive:true,force:true});
  });
  const sql=s=>db.query(s);
  await sql(await fs.readFile(new URL("../../../infra/postgres/init.sql",import.meta.url),"utf8"));
  await runMigrations(db);
  await sql("INSERT INTO users(email,display_name,password_hash,role_id,refresh_token_hash) SELECT 'owner@qa.invalid','Original','hash',id,'old' FROM roles WHERE name='OWNER'");
  await sql("INSERT INTO locations(name) VALUES ('Test')");
  await sql("INSERT INTO compliance_documents(location_id,title,kind) SELECT id,'Test','LICENSE' FROM locations LIMIT 1");
  const data=crypto.randomBytes(5*1024*1024);
  await db.query("INSERT INTO compliance_document_versions(document_id,version_number,filename,mime_type,content) SELECT id,1,'test','application/pdf',$1 FROM compliance_documents",[data]);
  await sql("UPDATE compliance_documents SET active_version_id=(SELECT id FROM compliance_document_versions)");
  await sql("INSERT INTO audit_logs(id,action,entity_type,request_id) VALUES(987,'qa','qa',gen_random_uuid())");
  const redis={scan:async()=>["0",[]],get:async()=>null};
  const source={JWT_ACCESS_SECRET:"source",PSEUDONYMIZATION_SECRET:"source-pseudonym"};
  const target={JWT_ACCESS_SECRET:"new",QC_DEDICATED_REDIS:"yes",QC_RESTORE_KEY:"a".repeat(64)};
  const password="backup-test-example";
  const file=dir+"/data.qcb";
  const deps={db,redis,env:target};
  await exportBackup({db,redis,env:source},file,password);
  assert.equal((await inspectBackup(db,file,password)).tables,77);
  // Reproduce the previous layout without weakening checks on any other table.
  const legacy=dir+"/legacy.qcb";
  await decode(file,password,async (manifest,it)=>{
    async function* before093(){
      const skip="krampus_souvenirs";
      yield Buffer.from(JSON.stringify({...manifest,schema:manifest.schema.filter(row=>row.name!==skip)}));
      for(const row of manifest.schema){
        for(;;){
          const {value}=await it.next();
          if(row.name!==skip)yield value;
          if(!value.length)break;
        }
      }
    }
    await encode(legacy,password,before093());
  });
  assert.equal((await inspectBackup(db,legacy,password)).tables,76);
  const owner=async()=>(await sql("SELECT display_name,refresh_token_hash FROM users")).rows[0];
  await sql("UPDATE users SET display_name='Previous'");
  await sql("DELETE FROM compliance_document_versions");
  await sql("ALTER TABLE users ADD CONSTRAINT qa CHECK (display_name='Previous')");
  await assert.rejects(restoreBackup(deps,file,password,dir),e=>e.code==="23514");
  assert.equal((await owner()).display_name,"Previous");
  await sql("ALTER TABLE users DROP CONSTRAINT qa");
  const {rollback}=await restoreBackup(deps,file,password,dir);
  assert.deepEqual(await owner(),{display_name:"Original",refresh_token_hash:null});
  const row=(await sql("SELECT content FROM compliance_documents d JOIN compliance_document_versions v ON v.id=d.active_version_id")).rows[0];
  assert.ok(row.content.equals(data));
  assert.equal((await sql("SELECT max(id) as id FROM audit_logs")).rows[0].id,"988");
  const state=await loadState(db,target);
  assert.equal(state.key,settingsKey(source).toString("hex"));
  assert.equal(state.env.PSEUDONYMIZATION_SECRET,"source-pseudonym");
  await assert.rejects(loadState(db,{...target,QC_RESTORE_KEY:"b".repeat(64)}));
  redis.get=async k=>k==="qc:restore-generation"?state.generation:null;
  await restoreBackup(deps,dir+"/"+rollback,password,dir);
  assert.equal((await owner()).display_name,"Previous");
  for(let day=1;day<=30;day++) await fs.writeFile(dir+"/daily-2026-01-"+String(day).padStart(2,"0")+".qcb","old");
  await dailyBackup(deps,dir,password,new Date("2026-02-01"));
  const names=await fs.readdir(dir);
  assert.equal(names.filter(n=>n.startsWith("daily-")).length,30);
  assert.ok(!names.includes("daily-2026-01-01.qcb"));
  assert.ok(names.includes(rollback));
  redis.get=async k=>k==="qc:restore-generation"?(await loadState(db,target)).generation:null;
  await restoreBackup(deps,legacy,password,dir);
  assert.equal((await owner()).display_name,"Original");
  assert.equal((await sql("SELECT * FROM krampus_souvenirs")).rowCount,0);
  assert.equal((await inspectBackup(db,dir+"/daily-2026-02-01.qcb",password)).owners,1);
});
