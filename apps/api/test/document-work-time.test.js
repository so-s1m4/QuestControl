import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { PGlite } from "@electric-sql/pglite";
import { documentWorkTime, prepareDocumentWorkTime } from "../src/document-work-time.js";

const entry = (id, day, start, end, extra = {}) => ({
  id, location_id: "site", arrived_at: `2026-09-${day}T${start}:00.000Z`, left_at: `2026-09-${day}T${end}:00.000Z`, ...extra,
});
const sample = [
  entry("1", "01", "09:00", "11:00"), entry("2", "01", "09:00", "11:00"),
  entry("3", "01", "13:30", "15:30"), entry("4", "01", "14:00", "16:00"),
  entry("5", "04", "15:00", "17:00"), entry("6", "04", "15:00", "17:00"),
  entry("7", "05", "10:30", "12:30"), entry("8", "05", "10:30", "12:30"),
  entry("9", "05", "12:00", "14:00"), entry("10", "05", "12:00", "14:00"),
];

test("documents use the same union of time as the work-time monthly summary", () => {
  const original = structuredClone(sample);
  const { reportRows, overflowRows, summary } = prepareDocumentWorkTime(sample, 20);
  assert.equal(summary.actual_hours, 10);
  assert.equal(summary.report_hours, 10);
  assert.equal(summary.source_entry_count, 10);
  assert.equal(summary.remaining_hours, 10);
  assert.equal(overflowRows.length, 0);
  assert.equal(reportRows.filter(row => row.arrived_at.startsWith("2026-09-01")).reduce((total, row) => total + row.hours, 0), 4.5);
  assert.equal(reportRows.filter(row => row.arrived_at.startsWith("2026-09-05")).reduce((total, row) => total + row.hours, 0), 3.5);
  const overlapping = reportRows.find(row => row.id === "4");
  assert.equal(overlapping.source_arrived_at, sample[3].arrived_at);
  assert.equal(overlapping.arrived_at, "2026-09-01T15:30:00.000Z");
  assert.deepEqual(sample, original);
  assert.deepEqual(prepareDocumentWorkTime([...sample].reverse(), 20), { reportRows, overflowRows, summary });
});

test("the limit selects whole source entries, skipping long entries and retaining later short ones", () => {
  const rows = [entry("long", "01", "08:00", "16:00"), entry("short", "01", "09:00", "10:00"), entry("later", "02", "09:00", "10:00")];
  const { reportRows, overflowRows, summary } = prepareDocumentWorkTime(rows, 2);
  assert.deepEqual(reportRows.map(row => row.id), ["short", "later"]);
  assert.equal(summary.actual_hours, 9);
  assert.equal(summary.report_hours, 2);
  assert.equal(summary.excluded_hours, 7);
  assert.equal(overflowRows.reduce((total, row) => total + row.hours, 0), 7);
  assert.equal(reportRows[0].arrived_at, rows[1].arrived_at);
  assert.equal(reportRows[0].left_at, rows[1].left_at);
});

test("overlapping full bookings consume only their additional time and no hours are invented", () => {
  const rows = [entry("a", "01", "08:00", "10:00"), entry("b", "01", "09:00", "11:00")];
  const result = prepareDocumentWorkTime(rows, 2.5);
  assert.equal(result.summary.report_hours, 2);
  assert.equal(result.summary.excluded_hours, 1);
  assert.equal(result.summary.remaining_hours, .5);
  assert.equal(result.reportRows[0].left_at, rows[0].left_at);
  assert.equal(prepareDocumentWorkTime(rows, 3).summary.report_hours, 3);
  assert.equal(prepareDocumentWorkTime([], 20).summary.report_hours, 0);
});

test("minute durations do not lose precision against a quarter-hour limit", () => {
  const rows = Array.from({ length: 20 }, (_, i) => entry(String(i), "01", `09:${String(i).padStart(2, "0")}`, `09:${String(i + 1).padStart(2, "0")}`));
  const result = prepareDocumentWorkTime(rows, .25);
  assert.equal(result.reportRows.length, 15);
  assert.equal(result.summary.report_hours, .25);
});

test("database source respects local report dates, employee selection and administrator locations", async () => {
  const db = new PGlite();
  const employee = "00000000-0000-0000-0000-000000000001", other = "00000000-0000-0000-0000-000000000002", admin = "00000000-0000-0000-0000-000000000003";
  const site = "00000000-0000-0000-0000-000000000011", hiddenSite = "00000000-0000-0000-0000-000000000012";
  try {
    await db.exec(`CREATE TABLE locations(id uuid PRIMARY KEY,name text,timezone text);
      CREATE TABLE rooms(id uuid PRIMARY KEY,name text);
      CREATE TABLE bookings(id uuid PRIMARY KEY,room_id uuid,customer_name text,product_name text);
      CREATE TABLE work_time_entries(id uuid PRIMARY KEY,user_id uuid,location_id uuid,booking_id uuid,booking_snapshot jsonb,arrived_at timestamptz,left_at timestamptz,note text);
      CREATE TABLE user_locations(user_id uuid,location_id uuid);`);
    await db.query("INSERT INTO locations VALUES($1,'Visible','Europe/Vienna'),($2,'Hidden','Europe/Vienna')", [site, hiddenSite]);
    await db.query("INSERT INTO user_locations VALUES($1,$2)", [admin, site]);
    const add = (id, user, location, start, end) => db.query("INSERT INTO work_time_entries(id,user_id,location_id,arrived_at,left_at,booking_snapshot) VALUES($1,$2,$3,$4,$5,$6)", [id, user, location, start, end, { reference: "ttg:visit", customerName: "Customer", productName: "Game", roomName: "VR" }]);
    await add("00000000-0000-0000-0000-000000000021", employee, site, "2026-08-31T21:30Z", "2026-08-31T23:30Z");
    await add("00000000-0000-0000-0000-000000000022", employee, site, "2026-09-30T21:30Z", "2026-09-30T23:30Z");
    await add("00000000-0000-0000-0000-000000000023", employee, site, "2026-09-30T22:00Z", "2026-09-30T23:00Z");
    await add("00000000-0000-0000-0000-000000000024", employee, hiddenSite, "2026-09-02T10:00Z", "2026-09-02T12:00Z");
    await add("00000000-0000-0000-0000-000000000025", other, site, "2026-09-03T10:00Z", "2026-09-03T12:00Z");
    const input = { userId: employee, from: "2026-09-01", to: "2026-09-30", maxHours: 20 };
    const before = (await db.query("SELECT * FROM work_time_entries ORDER BY id")).rows;
    const visible = await documentWorkTime(db, input, { role: "ADMIN", sub: admin });
    assert.equal(visible.entries.length, 2);
    assert.equal(visible.summary.actual_hours, 2);
    assert.equal(visible.reportRows[0].arrived_at, "2026-08-31T22:00:00.000Z");
    assert.equal(visible.reportRows[1].left_at, "2026-09-30T22:00:00.000Z");
    assert.equal(visible.entries[0].booking_id, "ttg:visit");
    assert.equal(visible.entries[0].booking_product, "Game");
    assert.equal("period_start" in visible.entries[0], false);
    assert.equal((await documentWorkTime(db, input, { role: "OWNER" })).summary.actual_hours, 4);
    assert.deepEqual((await db.query("SELECT * FROM work_time_entries ORDER BY id")).rows, before);
  } finally { await db.close(); }
});

test("the bundled script produces real daily hours, breaks and overnight rows", async () => {
  const source = await fs.readFile(new URL("../templates/monthly-work-time-report.py", import.meta.url), "utf8");
  const run = rows => {
    const child = spawnSync("python3", ["-c", `${source}\nimport json,sys\nprint(json.dumps(run(json.load(sys.stdin))))`], { input: JSON.stringify({ report_rows: rows, locations: [{ id: "site", timezone: "Europe/Vienna" }] }), encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout);
  };
  const result = run(sample);
  assert.equal(result.r01.h, "04:30");
  assert.equal(result.r04.h, "02:00");
  assert.equal(result.r05.h, "03:30");
  assert.equal(result.r01.ps, "13:00");
  assert.equal(result.r01.pe, "15:30");
  const overnight = run([entry("night", "05", "21:00", "23:00")]);
  assert.equal(overnight.r05.h, "01:00");
  assert.equal(overnight.r05.e, "24:00");
  assert.equal(overnight.r06.h, "01:00");
  assert.equal(overnight.r06.s, "00:00");
});
