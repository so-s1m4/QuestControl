import fs from "node:fs/promises";
import crypto from "node:crypto";
import {pipeline} from "node:stream/promises";
import copy from "pg-copy-streams";
import {encode,decode,check} from "./archive.js";
import {collectState,validateState,storeState,loadState,materialize} from "./state.js";

// A shared Postgres host must never turn a backup into an export of unrelated
// tables. Fail closed if migrations change the set of application tables.
const tables = `
app_settings audit_logs booking_participants bookings camera_presets camera_share_cameras camera_shares
cameras checkin_reservations checkin_submissions compliance_audit_capture_pairs compliance_audit_reports
compliance_capture_evidence compliance_capture_sessions compliance_checks compliance_document_versions
compliance_documents compliance_evidence compliance_monthly_audits compliance_notifications
compliance_requirements compliance_submissions devices document_library_files document_scripts
document_templates doorbell_calls external_api_keys external_booking_confirmations external_lan_services
games integrations inventory_asset_categories inventory_asset_checks inventory_assets
inventory_count_entries inventory_count_phone_links inventory_count_photos inventory_count_reminders
inventory_count_schedules inventory_counts inventory_items inventory_movements krampus_demo_turn
krampus_power_settings krampus_radio_action krampus_radio_audio krampus_radio_book krampus_radio_draft
krampus_radio_location krampus_radio_state krampus_radio_utterance krampus_sensor_event
krampus_sensor_state krampus_souvenirs local_sites location_plans locations people plan_zones roles rooms
session_inventory_deductions session_participants sessions telegram_connections telegram_link_codes
telegram_notification_log user_cameras user_locations user_signatures users voice_hints
vr_booking_launches vr_session_logs work_shifts work_time_entries
`.trim().split(/\s+/).sort();
const quote = name => '"'+name.replaceAll('"','""')+'"';
const target = name => 'public.'+quote(name);
const list = tables.map(target).join(",");
const empty = Buffer.alloc(0);

async function catalog(client) {
  const {rows} = await client.query(
    "SELECT c.relname AS name, array_agg(a.attname::text ORDER BY a.attname COLLATE \"C\") AS columns,"+
    " array_agg(format_type(a.atttypid,a.atttypmod) ORDER BY a.attname COLLATE \"C\") AS types"+
    " FROM pg_class c JOIN pg_attribute a ON c.oid=a.attrelid"+
    " WHERE c.relnamespace='public'::regnamespace AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped"+
    " AND c.relname NOT IN ('schema_migrations','_qc_restore') GROUP BY c.relname ORDER BY c.relname COLLATE \"C\""
  );
  check(JSON.stringify(rows.map(r=>r.name))===JSON.stringify(tables),"SCHEMA_MISMATCH");
  return rows;
}
const relation = row => target(row.name)+"("+row.columns.map(quote).join(",")+")";

async function stats(client) {
  return (await client.query(
    "SELECT (SELECT count(*)::int FROM users) AS users, (SELECT count(*)::int FROM locations) AS locations,"+
    " (SELECT count(*)::int FROM sessions) AS sessions, (SELECT count(*)::int FROM bookings) AS bookings,"+
    " (SELECT count(*)::int FROM users u JOIN roles r ON r.id=u.role_id"+
    " WHERE u.is_active AND u.deleted_at IS NULL AND r.name='OWNER') AS owners"
  )).rows[0];
}
function summary(m) {
  const {users,locations,sessions,bookings,owners}=m.stats;
  check([users,locations,sessions,bookings,owners].every(n=>Number.isSafeInteger(n)&&n>=0));
  check(typeof m.created==="string" && new Date(m.created).toISOString()===m.created);
  return {created:m.created,users,locations,sessions,bookings,owners,tables:m.schema.length,
    agents:Object.keys(m.state.redis).filter(k=>k.startsWith("agent-token:")).length,
    go2rtc:m.state.go2rtc !== null};
}

async function* snapshot(client,manifest) {
  yield Buffer.from(JSON.stringify(manifest));
  for (const row of manifest.schema) {
    const stream=client.query(copy.to("COPY "+relation(row)+" TO STDOUT WITH (FORMAT text, ENCODING 'UTF8')"));
    for await (const chunk of stream) {
      for (let i=0;i<chunk.length;i+=65536) yield chunk.subarray(i,i+65536);
    }
    yield empty;
  }
}
async function* tableBody(it) {
  for (;;) {
    const {value,done}=await it.next();
    check(!done);
    if (!value.length) return;
    yield value;
  }
}
async function transaction(db,mode,run) {
  const client=await db.connect();
  let failed=true;
  try {
    await client.query("BEGIN "+mode);
    await client.query("SET LOCAL lock_timeout='8s'; SET LOCAL DateStyle='ISO, YMD'; SET LOCAL TIME ZONE 'UTC'; SET LOCAL bytea_output='hex'");
    const result=await run(client);
    await client.query("COMMIT");
    failed=false;
    return result;
  } finally {
    // Drop failed connections rather than reusing a partially consumed COPY.
    client.release(failed);
  }
}

export async function exportBackup({db,redis,env=process.env},file,password) {
  const partial=file+"."+crypto.randomUUID()+".partial";
  try {
    const result=await transaction(db,"ISOLATION LEVEL REPEATABLE READ READ ONLY",async client=>{
      const schema=await catalog(client);
      const manifest={created:new Date().toISOString(),schema,stats:await stats(client),
        state:await collectState(redis,env)};
      await encode(partial,password,snapshot(client,manifest));
      return summary(manifest);
    });
    await fs.rename(partial,file);
    return result;
  } finally { await fs.rm(partial,{force:true}); }
}

function compatible(schema,m) {
  // An archive from before migration 093 has exactly one fewer table.
  // Match every column and type against the local catalog in either case.
  const source = m.schema?.length === schema.length-1
    ? schema.filter(row=>row.name!=="krampus_souvenirs") : schema;
  check(JSON.stringify(source)===JSON.stringify(m.schema),"SCHEMA_MISMATCH");
  validateState(m.state);
  return {source,info:summary(m)};
}

export async function inspectBackup(db,file,password) {
  const schema=await catalog(db);
  return decode(file,password,async (m,it)=>{
    const {source,info}=compatible(schema,m);
    for (const _ of source) {
      for await (const chunk of tableBody(it)) { /* validate framing without persisting plaintext */ }
    }
    return info;
  });
}

export async function assertIdle(client, redis) {
  const result=await client.query("SELECT 1 FROM sessions WHERE status IN ('RUNNING','PAUSED') UNION ALL "+
    "SELECT 1 FROM vr_session_logs WHERE status='ACTIVE' LIMIT 1");
  check(!result.rowCount,"ACTIVE_GAME");
  for (const {id} of (await client.query("SELECT id FROM locations")).rows) {
    const data=await redis.get("vr-active:"+id);
    check(!data || !JSON.parse(data).active?.length,"ACTIVE_GAME");
  }
}

async function loadTables(client,schema,it) {
  // Circular FKs (e.g. active document version) require deferred validation.
  // All SQL names come from this installation. No SQL from an archive is run.
  const refs=(await client.query(
    "SELECT conrelid::regclass::text AS tbl, conname FROM pg_constraint"+
    " WHERE contype='f' AND NOT condeferrable AND conrelid=ANY($1::regclass[])",
    [tables.map(target)])).rows;
  for (const r of refs) await client.query("ALTER TABLE "+r.tbl+" ALTER CONSTRAINT "+quote(r.conname)+" DEFERRABLE");
  await client.query("SET CONSTRAINTS ALL DEFERRED");
  await client.query("TRUNCATE "+list+" RESTART IDENTITY");
  // Don't generate duplicate sensor history from the restored current readings.
  await client.query("ALTER TABLE public.krampus_sensor_state DISABLE TRIGGER krampus_sensor_changes");
  for (const row of schema) {
    await pipeline(tableBody(it),client.query(copy.from("COPY "+relation(row)+" FROM STDIN WITH (FORMAT text, ENCODING 'UTF8')")));
  }
  await client.query("SET CONSTRAINTS ALL IMMEDIATE");
  await client.query("ALTER TABLE public.krampus_sensor_state ENABLE TRIGGER krampus_sensor_changes");
  for (const r of refs) await client.query("ALTER TABLE "+r.tbl+" ALTER CONSTRAINT "+quote(r.conname)+" NOT DEFERRABLE");
  const {next}=(await client.query("SELECT (coalesce(max(id),0)+1)::text AS next FROM audit_logs")).rows[0];
  check(/^[0-9]+$/.test(next));
  await client.query("ALTER SEQUENCE public.audit_logs_id_seq RESTART WITH "+next);
  await client.query("UPDATE users SET refresh_token_hash=NULL WHERE refresh_token_hash IS NOT NULL");
  await client.query("DELETE FROM telegram_link_codes");
}

// Only the offline recovery process calls this. The target's regular API,
// agents and background workers must be stopped before opening the wizard.
export async function restoreBackup({db,redis,env=process.env},file,password,directory) {
  check(env.QC_DEDICATED_REDIS==="yes" && env.QC_RESTORE_KEY,"DEDICATED_REDIS_REQUIRED");
  const preview=await inspectBackup(db,file,password);
  check(preview.owners>0,"NO_OWNER");
  await assertIdle(db,redis);
  const old=await loadState(db,env);
  const effective={...env};
  await materialize(old,redis,effective);
  let rollback=null;
  if (old || (await stats(db)).users) {
    rollback="before-"+crypto.randomUUID()+".qcb";
    const path=directory+"/"+rollback;
    await exportBackup({db,redis,env:effective},path,password);
    await inspectBackup(db,path,password);
  }
  await transaction(db,"",async client=>{
    await client.query("LOCK TABLE "+list+" IN ACCESS EXCLUSIVE MODE");
    await assertIdle(client,redis);
    const schema=await catalog(client);
    await decode(file,password,async(m,it)=>{
      const {source,info}=compatible(schema,m);
      await loadTables(client,source,it);
      const restored=await stats(client);
      check(restored.owners>0 && Object.entries(restored).every(([k,n])=>n===info[k]),"RESTORE_COUNTS");
      await storeState(client,m.state,env);
      await client.query("INSERT INTO audit_logs(action,entity_type,request_id,after_state) VALUES('backup.restore','backup',gen_random_uuid(),$1)",[info]);
    });
  });
  return {rollback};
}
