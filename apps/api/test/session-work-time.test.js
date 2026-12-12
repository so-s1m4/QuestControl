import {sheetRecord} from "../src/vr-booking-sheets.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { z } from "zod";
import { recordSessionWorkTime } from "../src/session-work-time.js";
import { documentWorkTime } from "../src/document-work-time.js";

const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const recorder = id(1), otherEmployee = id(2), location = id(3), room = id(4), booking = id(5), game = id(6), session = id(7);
const club = "00000000000000000000000001";
const start = "2026-10-22T12:00:00.000Z", end = "2026-10-22T13:00:00.000Z";
const migration = await fs.readFile(new URL("../../../infra/postgres/migrations/041-session-work-time.sql", import.meta.url), "utf8");
const workTimeMigration = await fs.readFile(new URL("../../../infra/postgres/migrations/022-work-time-entries.sql", import.meta.url), "utf8");

async function database() {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE users(id uuid PRIMARY KEY,display_name text);
    CREATE TABLE locations(id uuid PRIMARY KEY,name text,timezone text,external_id text);
    CREATE TABLE rooms(id uuid PRIMARY KEY,location_id uuid REFERENCES locations(id),name text,kind text);
    CREATE TABLE bookings(id uuid PRIMARY KEY,room_id uuid REFERENCES rooms(id),customer_name text,product_name text);
    CREATE TABLE games(id uuid PRIMARY KEY,room_id uuid REFERENCES rooms(id),name text,is_active boolean);
    CREATE TABLE sessions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),booking_id uuid REFERENCES bookings(id),room_id uuid REFERENCES rooms(id),game_id uuid REFERENCES games(id),status text,started_at timestamptz,ended_at timestamptz,remaining_seconds int,manual_player_count int,sheet_sync_status text,sheet_sync_payload jsonb);
    CREATE TABLE booking_participants(booking_id uuid,person_id uuid,participant_role text,category_at_booking text,age_band_at_booking text);
    CREATE TABLE session_participants(session_id uuid,person_id uuid,participant_role text,category_at_play text,age_band_at_play text);
  `);
  await db.exec(workTimeMigration);
  await db.exec(migration);
  await db.exec(migration);
  await db.query("INSERT INTO users VALUES($1,'Recorder'),($2,'Other employee')", [recorder, otherEmployee]);
  await db.query("INSERT INTO locations VALUES($1,'Site','Europe/Vienna',$2)", [location, club]);
  await db.query("INSERT INTO rooms VALUES($1,$2,'VR')", [room, location]);
  await db.query("INSERT INTO bookings VALUES($1,$2,'Customer','General Pass')", [booking, room]);
  await db.query("INSERT INTO games VALUES($1,$2,'Game',true)", [game, room]);
  return db;
}

async function insertSession(db, sessionId = session, startsAt = start, endsAt = end) {
  await db.query("INSERT INTO sessions(id,booking_id,room_id,game_id,status,started_at,ended_at) VALUES($1,$2,$3,$4,'FINISHED',$5,$6)", [sessionId, booking, room, game, startsAt, endsAt]);
}

test("a one-hour session gives its recorder two hours, appears in Documents and is idempotent", async () => {
  const db = await database();
  try {
    await insertSession(db);
    const saved = await recordSessionWorkTime(db, session, recorder);
    assert.equal(saved.user_id, recorder);
    assert.equal(saved.created_by, recorder);
    assert.equal(saved.location_id, location);
    assert.equal(saved.booking_id, booking);
    assert.equal(saved.session_id, session);
    assert.equal(saved.arrived_at.toISOString(), "2026-10-22T11:30:00.000Z");
    assert.equal(saved.left_at.toISOString(), "2026-10-22T13:30:00.000Z");
    assert.equal(saved.booking_snapshot.productName, "Game");
    assert.equal((await db.query("SELECT ended_at-started_at duration FROM sessions WHERE id=$1", [session])).rows[0].duration, "01:00:00");
    const retry = await recordSessionWorkTime(db, session, otherEmployee);
    assert.equal(retry.id, saved.id);
    assert.equal(retry.user_id, recorder);
    assert.equal((await db.query("SELECT COUNT(*)::int count FROM work_time_entries")).rows[0].count, 1);
    const report = await documentWorkTime(db, { userId: recorder, from: "2026-10-01", to: "2026-10-31", maxHours: 20 }, { role: "OWNER" });
    assert.equal(report.summary.actual_hours, 2);
    assert.equal(report.summary.report_hours, 2);
  } finally { await db.close(); }
});

test("rollback or deletion removes only the session's automatic entry and leaves manual time intact", async () => {
  const db = await database();
  try {
    await db.query("INSERT INTO work_time_entries(user_id,location_id,booking_id,arrived_at,left_at) VALUES($1,$2,$3,$4,$5)", [recorder, location, booking, start, end]);
    await db.query("BEGIN");
    await insertSession(db);
    await recordSessionWorkTime(db, session, recorder);
    await db.query("ROLLBACK");
    assert.equal((await db.query("SELECT COUNT(*)::int count FROM sessions")).rows[0].count, 0);
    assert.equal((await db.query("SELECT COUNT(*)::int count FROM work_time_entries")).rows[0].count, 1);
    await insertSession(db);
    await recordSessionWorkTime(db, session, recorder);
    await db.query("DELETE FROM sessions WHERE id=$1", [session]);
    const remaining = (await db.query("SELECT * FROM work_time_entries")).rows;
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].session_id, null);
  } finally { await db.close(); }
});

test("failure to write work time rolls back the session, and padding crosses midnight correctly", async () => {
  const db = await database();
  try {
    await db.query("BEGIN");
    await insertSession(db);
    await assert.rejects(recordSessionWorkTime(db, session, id(999)), /foreign key/i);
    await db.query("ROLLBACK");
    assert.equal((await db.query("SELECT COUNT(*)::int count FROM sessions")).rows[0].count, 0);
    await insertSession(db, session, "2026-10-22T21:00:00Z", "2026-10-22T22:00:00Z");
    const saved = await recordSessionWorkTime(db, session, recorder);
    assert.equal(saved.arrived_at.toISOString(), "2026-10-22T20:30:00.000Z");
    assert.equal(saved.left_at.toISOString(), "2026-10-22T22:30:00.000Z");
    assert.equal((saved.left_at - saved.arrived_at) / 3_600_000, 2);
  } finally { await db.close(); }
});

for(const count of [0,1,4]) test(`record visit with ${count} linked launches once even if Sheets fails`, async () => {
  const db = await database();
  try {
    const source = await fs.readFile(new URL("../src/server.js", import.meta.url), "utf8");
    const routeStart = source.indexOf('app.post("/time-to-grow/sessions/record"');
    const route = source.slice(routeStart, source.indexOf("\n});", routeStart) + 4);
    let handler;
    const pool = { query: (sql, params) => db.query(sql, params), connect: async () => ({ query: (sql, params) => db.query(sql, params), release() {} }) };
    const external = { id: "visit", externalId: "visit", canImport: true, product: { effective_name: "General Pass" }, start: { time: "14:00" }, order: {}, owner: {} };
    const dependencies = {
      app: { post: (...args) => { handler = args.at(-1); } }, auth: () => {}, permit: () => () => {}, z, db: pool,
      locationAllowed: async () => true, fetchTimeToGrowBookings: async () => [external],
      importTimeToGrowBooking: async () => ({ booking: { id: booking, room_id: room } }),
      sheetLaunches: async ()=>Array.from({length:count},(_,i)=>({nonce:String(i),game_name:i?"Second":"Game",stations:["SP01","SP02"],minutes:60,start_time:"14:00"})),
      sheetRecord, recordSessionWorkTime, audit: async () => {}, sendTelegramImportantLog: async () => {},
      timeToGrowBookingPricing: () => ({ total: 80, pricePerPerson: 40 }),
      syncStoredSessionToGoogleSheets: async () => ({ configured: true, ok: false, status: "FAILED", error: "offline" }),
    };
    new Function(...Object.keys(dependencies), route)(...Object.values(dependencies));
    const req = { user: { sub: recorder, role: "OPERATOR" }, body: { clubId: club, date: "2026-10-22", bookingId: "visit", gameId: game, startedAt: start, endedAt: end, playerCount: 2, deductions: [], userId: otherEmployee } };
    const res = { status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    await db.query("UPDATE rooms SET kind='VR'");
    if(count){
      delete req.body.gameId;
      req.body.launchIds=[];
      await handler(req,res);
      assert.equal(res.body.error,"VR_LAUNCHES_CHANGED");
      req.body.launchIds=Array.from({length:count},(_,i)=>String(i));
    }
    await handler(req, res);
    assert.equal(res.statusCode, 502);
    const recorded=(await db.query("SELECT game_id,sheet_sync_payload FROM sessions")).rows[0];
    assert.equal(recorded.game_id,game);
    const stored=recorded.sheet_sync_payload;
    const rows=[stored.payload,...(stored.extraRows||[])];
    assert.equal(rows.length,count||1);
    assert.equal(rows.reduce((sum,row)=>sum+row.total,0),80);
    assert.equal(res.body.error, "GOOGLE_SHEETS_SYNC_FAILED");
    const saved = (await db.query("SELECT * FROM work_time_entries")).rows;
    assert.equal(saved.length, 1);
    assert.equal(saved[0].id, res.body.workTimeEntryId);
    assert.equal(saved[0].user_id, recorder);
    assert.equal((saved[0].left_at - saved[0].arrived_at) / 3_600_000, 2);
    assert.equal((await db.query("SELECT COUNT(*)::int count FROM sessions")).rows[0].count, 1);
    await handler(req, res);
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.error, "SESSION_ALREADY_RECORDED");
    assert.equal((await db.query("SELECT COUNT(*)::int count FROM work_time_entries")).rows[0].count, 1);
  } finally { await db.close(); }
});
