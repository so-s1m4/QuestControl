import crypto from "node:crypto";
import fs from "node:fs/promises";
import pg from "pg";
import Redis from "ioredis";
import {check} from "./archive.js";

// Deliberately exclude connection strings, bootstrap passwords, login signing
// secrets, deployment credentials and arbitrary process environment variables.
const portable = new Set((
  "PSEUDONYMIZATION_SECRET TELEGRAM_BOT_TOKEN TELEGRAM_BOT_USERNAME " +
  "TUYA_CLIENT_ID TUYA_CLIENT_SECRET TUYA_BASE_URL TUYA_MESSAGE_URL TUYA_BRIDGE_ACCOUNTS_JSON " +
  "TUYA_BRIDGE_ACCOUNT_1_API_URL TUYA_BRIDGE_ACCOUNT_1_RTSP_URL TUYA_BRIDGE_ACCOUNT_2_API_URL " +
  "TUYA_BRIDGE_ACCOUNT_2_RTSP_URL TUYA_BRIDGE_ACCOUNT_2_ENABLED TUYA_WEBRTC_SINGLE_SESSION " +
  "TIME_TO_GROW_BASE_URL TIME_TO_GROW_CLUB_ID TIME_TO_GROW_VIENNA_CLUB_ID TIME_TO_GROW_JWT " +
  "TIME_TO_GROW_EMAIL TIME_TO_GROW_PASSWORD VR_SANKT_POELTEN_PANEL_URL VR_SANKT_POELTEN_DEVICE_URL " +
  "VR_SANKT_POELTEN_SOCKS_URL VR_SANKT_POELTEN_COMMANDS KRAMPUS_OPENAI_API_KEY " +
  "QUESTCONTROL_AI_ROUTER_TOKEN QUESTCONTROL_AI_ROUTER_URL"
).split(" "));
const agent = /^agent-token:[A-Za-z0-9._:-]{1,200}$/;
const catalog = /^vr-catalog:[a-zA-Z0-9_-]+$/;
const marker = "qc:restore-generation";

export function settingsKey(env) {
  return env.QC_SETTINGS_KEY ? Buffer.from(env.QC_SETTINGS_KEY,"hex")
    : crypto.createHash("sha256").update(env.JWT_ACCESS_SECRET).digest();
}

async function keys(redis, pattern) {
  let cursor = "0";
  const result = new Set();
  do {
    const [next, batch] = await redis.scan(cursor,"MATCH",pattern,"COUNT",500);
    cursor = next;
    for (const name of batch) result.add(name);
  } while (cursor !== "0");
  return [...result];
}

export async function collectState(redis, env) {
  const values = {};
  for (const name of await keys(redis,"agent-token:*")) {
    values[name] = await redis.get(name);
  }
  for (const name of await keys(redis,"vr-catalog:*")) {
    values[name] = await redis.hgetall(name);
  }
  const go2rtc = env.QC_GO2RTC_FILE ? await fs.readFile(env.QC_GO2RTC_FILE,"utf8") : null;
  const state = {
    key:settingsKey(env).toString("hex"),
    env:Object.fromEntries([...portable].filter(k=>env[k] !== undefined).map(k=>[k,env[k]])),
    redis:values, go2rtc
  };
  validateState(state);
  return state;
}
export function validateState(state) {
  check(/^[a-f0-9]{64}$/.test(state.key));
  check(state.go2rtc === null || typeof state.go2rtc === "string");
  for (const [k,v] of Object.entries(state.env)) {
    check(portable.has(k) && typeof v === "string" && !v.includes("\0"));
  }
  for (const [k,v] of Object.entries(state.redis)) {
    check(agent.test(k) ? typeof v === "string" && /^[a-f0-9]{64}$/.test(v)
      : catalog.test(k) && v && typeof v === "object" && !Array.isArray(v)
        && Object.values(v).every(s=>typeof s === "string"));
  }
}

function wrappingKey(env) {
  check(env.QC_RESTORE_KEY && /^[a-f0-9]{64}$/.test(env.QC_RESTORE_KEY),"MISSING_RESTORE_KEY");
  return Buffer.from(env.QC_RESTORE_KEY,"hex");
}
// PostgreSQL commits both data and an encrypted, replayable Redis/config handoff.
// Redis is a dedicated instance on the migration target. No session cookies,
// in-flight commands or old tickets should survive a restore.
export async function storeState(client,state,env) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm",wrappingKey(env),nonce);
  const body = Buffer.concat([cipher.update(JSON.stringify({...state,generation:crypto.randomUUID()})),cipher.final()]);
  await client.query("CREATE TABLE IF NOT EXISTS public._qc_restore (id boolean PRIMARY KEY CHECK(id), payload bytea NOT NULL)");
  await client.query("INSERT INTO public._qc_restore VALUES(true,$1) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
    [Buffer.concat([nonce,cipher.getAuthTag(),body])]);
}

export async function loadState(client,env) {
  if (!(await client.query("SELECT to_regclass('public._qc_restore') AS present")).rows[0].present) return null;
  const data = (await client.query("SELECT payload FROM public._qc_restore WHERE id")).rows[0].payload;
  const decipher = crypto.createDecipheriv("aes-256-gcm",wrappingKey(env),data.subarray(0,12));
  decipher.setAuthTag(data.subarray(12,28));
  const state = JSON.parse(Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]));
  validateState(state);
  return state;
}

export async function materialize(state, redis, env) {
  if (!state) return;
  for (const [key,value] of Object.entries(state.env)) env[key] ??= value;
  env.QC_SETTINGS_KEY = state.key;
  if (await redis.get(marker) === state.generation) return;
  check(env.QC_DEDICATED_REDIS === "yes","DEDICATED_REDIS_REQUIRED");
  const tx = redis.multi();
  // Only clear known QuestControl namespaces, even on a dedicated instance.
  for (const name of await keys(redis,"*")) {
    if (/^(agent-token:|agents$|vr-|camera-stream:|tunnel:|tuya:)/.test(name)) tx.del(name);
  }
  for (const [name,value] of Object.entries(state.redis)) {
    if (agent.test(name)) tx.set(name,value);
    else if (Object.keys(value).length) tx.hset(name,value);
  }
  check((await tx.exec()).every(([err])=>!err),"REDIS_RESTORE_FAILED");
  if (env.QC_GO2RTC_FILE) {
    await fs.writeFile(env.QC_GO2RTC_FILE+".tmp",state.go2rtc ?? "streams: {}\n",{mode:0o600});
    await fs.rename(env.QC_GO2RTC_FILE+".tmp",env.QC_GO2RTC_FILE);
  }
  await redis.set(marker,state.generation);
}

export async function startRestored(env) {
  const db = new pg.Client({connectionString:env.DATABASE_URL});
  const redis = new Redis(env.REDIS_URL,{maxRetriesPerRequest:2});
  try {
    await db.connect();
    const state = await loadState(db,env);
    check(state,"RESTORE_REQUIRED");
    await materialize(state,redis,env);
    // Rotate authentication after every import, even for an in-place rollback.
    for (const name of ["JWT_ACCESS_SECRET","JWT_REFRESH_SECRET"]) {
      env[name] = crypto.createHmac("sha256",env[name]).update(state.generation).digest("hex");
    }
  } finally { redis.disconnect(); await db.end(); }
}
