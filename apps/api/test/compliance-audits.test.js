import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { addAuditMonths, registerComplianceAudits, scheduleComplianceChecks } from "../src/compliance-audits.js";

const migration = await readFile(new URL("../../../infra/postgres/migrations/042-compliance-audits.sql", import.meta.url), "utf8");
const reportMigration = await readFile(new URL("../../../infra/postgres/migrations/045-compliance-audit-reports.sql", import.meta.url), "utf8");
const overdueReportMigration = await readFile(new URL("../../../infra/postgres/migrations/052-audit-overdue-report.sql", import.meta.url), "utf8");
const captureMigration = await readFile(new URL("../../../infra/postgres/migrations/047-audit-mobile-capture.sql", import.meta.url), "utf8");
const multiplePhotosMigration = await readFile(new URL("../../../infra/postgres/migrations/053-audit-capture-multiple-photos.sql", import.meta.url), "utf8");
const photoSetMigration = await readFile(new URL("../../../infra/postgres/migrations/054-audit-photo-set-review.sql", import.meta.url), "utf8");
const auditPairMigration = await readFile(new URL("../../../infra/postgres/migrations/048-audit-capture-pairs.sql", import.meta.url), "utf8");
const removeRequirementMigration = await readFile(new URL("../../../infra/postgres/migrations/049-compliance-requirement-removal.sql", import.meta.url), "utf8");
const zone = "00000000-0000-4000-8000-000000000014";
const foreignZone = "00000000-0000-4000-8000-000000000015";
const secondLocation = "00000000-0000-4000-8000-000000000016";
const admin = "00000000-0000-4000-8000-000000000017";
const owner = "00000000-0000-4000-8000-000000000001";
const technician = "00000000-0000-4000-8000-000000000002";
const operator = "00000000-0000-4000-8000-000000000003";
const location = "00000000-0000-4000-8000-000000000010";
const asset = "00000000-0000-4000-8000-000000000012";
const qr = "qc-inventory:00000000-0000-4000-8000-000000000013";
const pdf = { filename: "license.pdf", mimeType: "application/pdf", contentBase64: Buffer.from("%PDF-1.6\n%%EOF").toString("base64") };
const photo = {
  type: "PHOTO",
  filename: "speaker.png",
  mimeType: "image/png",
  contentBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/SHyZwcAAAAASUVORK5CYII=",
};

async function setup(runAi, reports = {}) {
  const pg = new PGlite();
  await pg.exec(`
    CREATE TABLE roles(id text PRIMARY KEY,name text NOT NULL);
    CREATE TABLE users(id uuid PRIMARY KEY,role_id text REFERENCES roles(id),display_name text,is_active boolean DEFAULT true,deleted_at timestamptz);
    CREATE TABLE locations(id uuid PRIMARY KEY,name text,timezone text);
    CREATE TABLE rooms(id uuid PRIMARY KEY,location_id uuid REFERENCES locations(id),name text);
    CREATE TABLE user_locations(user_id uuid REFERENCES users(id),location_id uuid REFERENCES locations(id));
    CREATE TABLE telegram_connections(user_id uuid PRIMARY KEY REFERENCES users(id),chat_id bigint);
    CREATE TABLE inventory_assets(id uuid PRIMARY KEY,location_id uuid NOT NULL REFERENCES locations(id),
      name text NOT NULL,qr_token uuid UNIQUE,retired_at timestamptz);
  `);
  await pg.exec(migration);
  await pg.exec(migration);
  await pg.exec(reportMigration);
  await pg.exec(reportMigration);
  await pg.exec(captureMigration);
  await pg.exec(multiplePhotosMigration);
  await pg.exec(photoSetMigration);
  await pg.exec(auditPairMigration);
  await pg.exec(removeRequirementMigration);
  await pg.exec(overdueReportMigration);
  await pg.exec("INSERT INTO roles VALUES('owner','OWNER'),('technician','TECHNICIAN'),('operator','OPERATOR'),('admin','ADMIN')");
  await pg.query("INSERT INTO users(id,role_id,display_name) VALUES($1,'owner','Owner'),($2,'technician','Technician'),($3,'operator','Operator'),($4,'admin','Admin')", [owner, technician, operator, admin]);
  await pg.query("INSERT INTO locations VALUES($1,'Vienna','Europe/Vienna'),($2,'Other','Europe/Vienna')", [location, secondLocation]);
  await pg.query("INSERT INTO rooms VALUES($1,$2,'VR'),($3,$4,'Other zone')", [zone, location, foreignZone, secondLocation]);
  await pg.query("INSERT INTO user_locations VALUES($1,$2),($3,$2),($4,$2)", [technician, location, operator, admin]);
  await pg.query("INSERT INTO telegram_connections VALUES($1,100),($2,101)", [owner, technician]);
  await pg.query("INSERT INTO inventory_assets(id,location_id,name,qr_token) VALUES($1,$2,'Speaker',$3)", [asset, location, qr.split(":")[1]]);
  const today = (await pg.query("SELECT to_char(now() AT TIME ZONE 'Europe/Vienna','YYYY-MM-DD') today")).rows[0].today;

  // PGlite uses one connection. Keep that connection exclusive during each transaction.
  let tail = Promise.resolve();
  async function lock() {
    const prior = tail;
    let release;
    tail = new Promise(resolve => { release = resolve; });
    await prior;
    return release;
  }
  const db = {
    async query(...args) {
      const release = await lock();
      try { return await pg.query(...args); } finally { release(); }
    },
    async connect() {
      const release = await lock();
      return { query: pg.query.bind(pg), release };
    },
  };
  const routes = new Map();
  const app = Object.fromEntries(["get", "post", "patch", "put", "delete"].map(method => [
    method, (path, ...handlers) => routes.set(method + path, handlers.at(-1)),
  ]));
  const telegram = [];
  const worker = registerComplianceAudits(app, {
    db, auth: () => {}, locationAllowed: (_req, id) => id === location, audit: async () => {},
    runAi, sendNotification: async (chatId, message) => telegram.push({ chatId, message }), ...reports,
  });
  return {
    pg, db, today, worker, telegram,
    async call(method, path, { body = {}, params = {}, query = { locationId: location }, user = { sub: owner, role: "OWNER" }, headers = {} } = {}) {
      const response = {
        statusCode: 200, headers: {},
        status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; },
        set(key, value) { this.headers[key] = value; return this; }, type(value) { return this.set("Content-Type", value); },
        attachment(value) { return this.set("Content-Disposition", value); }, send(value) { this.body = value; }, end() {},
      };
      await routes.get(method + "/compliance" + path)(
        { body, params, query, user, get: key => headers[key.toLowerCase()] }, response, error => { throw error; },
      );
      return response;
    },
  };
}

test("calendar addition clips month-end while a fixed anchor can retain its original day", () => {
  assert.equal(addAuditMonths("2026-08-31", 6), "2027-02-28");
  assert.equal(addAuditMonths("2026-08-31", 12), "2027-08-31");
  assert.equal(addAuditMonths("2028-01-31", 1), "2028-02-29");
});

test("an administrator can confirm the latest eligible photos while keeping the agent's verdict", async () => {
  const verdicts = ["REWORK", "NONCOMPLIANT", "REWORK"];
  const h = await setup(async () => ({ verdict: verdicts.shift(), explanation: "Possible streaks" }));
  try {
    const user = { sub: admin, role: "ADMIN" };
    const assigned = { sub: technician, role: "TECHNICIAN" };
    const { body: rule } = await h.call("post", "/requirements", { body: {
      locationId: location, title: "Cleaning check", instructions: "Inspect the mirror",
      expectedResult: "Clean mirror", photoCriteria: ["No streaks"], evidenceTypes: ["PHOTO", "FILE"], assigneeId: technician,
    } });
    await scheduleComplianceChecks(h.db);
    const readCheck = async (viewer = user) => (await h.call("get", "/checks", { user: viewer })).body.checks[0];
    const params = { id: (await readCheck()).id };
    const submit = evidence => h.call("post", "/checks/:id/submit", { params, user: assigned, body: { checkedOn: h.today, evidence } });
    const review = (submissionId, reviewer = user) => h.call("post", "/checks/:id/review", {
      params, user: reviewer, body: { accept: true, photoOverrideSubmissionId: submissionId, comment: "Light reflecting off the glass" },
    });
    const evidence = [photo, { type: "FILE", ...pdf }];
    assert.equal((await submit([photo])).body.error, "REQUIRED_EVIDENCE_MISSING");
    const first = (await submit(evidence)).body.submissionId;
    assert.equal((await review(first)).body.error, "PHOTO_OVERRIDE_UNAVAILABLE");
    await h.worker.runOnce();
    assert.equal((await readCheck()).canOverridePhotoVerdict, true);
    assert.equal((await readCheck(assigned)).canOverridePhotoVerdict, false);
    assert.equal((await review(first, assigned)).statusCode, 403);

    const second = (await submit(evidence)).body.submissionId;
    await h.worker.runOnce();
    assert.equal((await readCheck()).status, "NONCOMPLIANT");
    assert.equal((await review(first)).body.error, "PHOTO_OVERRIDE_UNAVAILABLE");
    await h.call("patch", "/requirements/:id", { params: { id: rule.id }, body: { photoCriteria: ["Check the frame too"] } });
    assert.equal((await readCheck()).canOverridePhotoVerdict, false);
    assert.equal((await review(second)).body.error, "PHOTO_OVERRIDE_UNAVAILABLE");

    const latest = (await submit(evidence)).body.submissionId;
    await h.worker.runOnce();
    assert.equal((await review(latest)).body.photoVerdictOverridden, true);
    const accepted = await readCheck();
    assert.equal(accepted.status, "COMPLETED");
    assert.equal(accepted.checkedOn, h.today);
    assert.equal(accepted.canOverridePhotoVerdict, false);
    const [submission] = accepted.submissions;
    assert.equal(submission.reviewerId, admin);
    assert.ok(submission.reviewedAt);
    assert.equal(submission.reviewComment, "Light reflecting off the glass");
    const storedPhoto = submission.evidence.find(item => item.type === "PHOTO");
    assert.equal(storedPhoto.verdict, "REWORK");
    assert.equal(storedPhoto.explanation, "Possible streaks");
    const file = await h.call("get", "/evidence/:id/file", { user, params: { id: storedPhoto.id } });
    assert.equal(Buffer.from(file.body).toString("base64"), photo.contentBase64);
  } finally {
    await h.pg.close();
  }
});

test("editing an active requirement updates open proof rules and cannot accept a stale photo evaluation", async () => {
  let releasePrevious;
  const previousFinished = new Promise(resolve => { releasePrevious = resolve; });
  let startPrevious;
  const previousStarted = new Promise(resolve => { startPrevious = resolve; });
  const h = await setup(async (operation, input) => {
    assert.equal(operation, "evaluatePhoto");
    if (input.criteria[0] === "Old criterion") {
      startPrevious();
      await previousFinished;
      return { verdict: "ACCEPTED", explanation: "Accepted under the old criterion" };
    }
    return { verdict: "REWORK", explanation: "The new area is not visible" };
  });
  let running;
  try {
    const { body: rule } = await h.call("post", "/requirements", { body: {
      locationId: location, title: "Original cleaning check", instructions: "Old instructions",
      expectedResult: "Old result", evidenceTypes: ["PHOTO"], photoCriteria: ["Old criterion"],
    } });
    const month = h.today.slice(0, 7);
    const previousMonth = addAuditMonths(month + "-01", -1);
    await h.pg.query("UPDATE compliance_requirements SET activated_at=$2::date + time '12:00' WHERE id=$1", [rule.id, previousMonth]);
    await scheduleComplianceChecks(h.db);
    const { rows: [previous, current] } = await h.pg.query(
      "SELECT id,snapshot FROM compliance_checks WHERE requirement_id=$1 ORDER BY due_date", [rule.id],
    );
    await h.pg.query("UPDATE compliance_checks SET status='COMPLETED',completed_at=now() WHERE id=$1", [previous.id]);
    const submit = evidence => h.call("post", "/checks/:id/submit", {
      params: { id: current.id }, body: { checkedOn: h.today, evidence },
    });
    assert.equal((await submit([photo])).body.status, "PENDING_AI");
    running = h.worker.runOnce();
    await Promise.race([previousStarted, running]);

    const changed = await h.call("patch", "/requirements/:id", { params: { id: rule.id }, body: {
      title: "Updated cleaning check", instructions: "New instructions", expectedResult: "Updated result",
      evidenceTypes: ["PHOTO", "COMMENT"], photoCriteria: ["New criterion"],
    } });
    assert.equal(changed.statusCode, 200);
    const readCheck = async () => (await h.call("get", "/checks")).body.checks.find(item => item.id === current.id);
    const reopened = await readCheck();
    assert.equal(reopened.status, "REWORK");
    assert.deepEqual(reopened.requirement.photoCriteria, ["New criterion"]);
    assert.deepEqual(reopened.requirement.evidenceTypes, ["PHOTO", "COMMENT"]);
    assert.equal(reopened.requirement.instructions, "New instructions");
    assert.ok(reopened.submissions[0].reviewComment);
    assert.deepEqual((await h.pg.query("SELECT snapshot FROM compliance_checks WHERE id=$1", [previous.id])).rows[0].snapshot, previous.snapshot);
    assert.equal((await submit([photo])).body.error, "REQUIRED_EVIDENCE_MISSING");
    assert.equal((await submit([photo, { type: "COMMENT", value: "New check performed" }, { type: "READING", value: "42" }])).body.error, "CHECK_EVIDENCE_CHANGED");
    assert.equal((await submit([photo, { type: "COMMENT", value: "New check performed" }])).body.status, "PENDING_AI");

    releasePrevious();
    await running;
    assert.equal((await readCheck()).status, "PENDING_AI");
    await h.worker.runOnce();
    const result = await readCheck();
    assert.equal(result.status, "REWORK");
    assert.equal(result.submissions[0].evidence.find(item => item.type === "PHOTO").explanation, "The new area is not visible");
    assert.equal(result.submissions[1].evidence[0].verdict, null);
  } finally {
    releasePrevious();
    await running?.catch(() => {});
    await h.pg.close();
  }
});

test("a weekly audit starts in the first eligible local week and keeps one occurrence per week", async () => {
  const h = await setup(async () => ({}));
  try {
    const result = await h.call("post", "/requirements", { body: {
      locationId: location, title: "Quest boxes functional check", instructions: "Start every game",
      expectedResult: "Record the result for every box", scheduleKind: "WEEKLY", reminderOffsetsDays: [1],
      assigneeId: technician, evidenceTypes: ["COMMENT"],
    } });
    assert.equal(result.statusCode, 201);
    assert.equal(result.body.weeklyDueDay, 5);
    const requirementId = result.body.id;
    // Start on a Saturday. The previous Friday must not become an overdue check.
    await h.pg.query(
      `UPDATE compliance_requirements SET activated_at=
       (date_trunc('week',$2::date)-interval '16 days') AT TIME ZONE 'Europe/Vienna' WHERE id=$1`,
      [requirementId, h.today],
    );
    await scheduleComplianceChecks(h.db);
    await scheduleComplianceChecks(h.db);
    const { rows: expected } = await h.pg.query(
      `SELECT 'WEEKLY:'||week::date AS occurrence_key,week::date::text AS opens_on,
         (week::date+4)::text AS due_date
       FROM generate_series(date_trunc('week',$1::date)-interval '2 weeks',date_trunc('week',$1::date),interval '1 week') AS week
       ORDER BY week`, [h.today],
    );
    const checks = () => h.pg.query(
      `SELECT id,occurrence_key,opens_on::text,due_date::text,status,snapshot
       FROM compliance_checks WHERE requirement_id=$1 ORDER BY due_date`, [requirementId],
    );
    const { rows } = await checks();
    assert.deepEqual(rows.map(({ occurrence_key, opens_on, due_date }) => ({ occurrence_key, opens_on, due_date })), expected);
    assert.ok(rows.every(row => row.status === "OPEN" && row.snapshot.weeklyDueDay === 5));
    const submit = await h.call("post", "/checks/:id/submit", {
      params: { id: rows.at(-1).id }, user: { sub: technician, role: "TECHNICIAN" },
      body: { checkedOn: h.today, evidence: [{ type: "COMMENT", value: "All boxes completed the test." }] },
    });
    assert.equal(submit.body.status, "COMPLETED");
    await h.worker.runOnce();
    assert.equal((await checks()).rows.length, expected.length);
    assert.ok(h.telegram.some(item => Number(item.chatId) === 101 && item.message.includes(result.body.title)));
    const updated = await h.call("patch", "/requirements/:id", { params: { id: requirementId }, body: { weeklyDueDay: 7 } });
    assert.equal(updated.body.weeklyDueDay, 7);
    const { rows: [dates] } = await h.pg.query(
      "SELECT (date_trunc('week',$1::date)::date+13)::text AS next_due", [h.today],
    );
    const { body } = await h.call("get", "/checks");
    assert.equal(body.upcoming.find(row => row.requirementId === requirementId).dueDate, dates.next_due);

    const monthly = await h.call("post", "/requirements", { body: {
      locationId: location, title: "Former monthly schedule", instructions: "Run the test", expectedResult: "Test passed",
    } });
    await h.pg.query("UPDATE compliance_requirements SET activated_at=now()-interval '8 weeks' WHERE id=$1", [monthly.body.id]);
    const converted = await h.call("patch", "/requirements/:id", {
      params: { id: monthly.body.id }, body: { scheduleKind: "WEEKLY", reminderOffsetsDays: [1] },
    });
    assert.equal(converted.statusCode, 200);
    await scheduleComplianceChecks(h.db);
    assert.equal((await h.pg.query("SELECT id FROM compliance_checks WHERE requirement_id=$1 AND due_date<$2", [monthly.body.id, h.today])).rowCount, 0);
  } finally { await h.pg.close(); }
});

test("editing calendar deadlines preserves completed history and applies to all open periods", async () => {
  const h = await setup(async () => ({}));
  try {
    const { body: rule } = await h.call("post", "/requirements", { body: {
      locationId: location, title: "Periodic inspection", instructions: "Inspect the entry", expectedResult: "Meets the check",
      scheduleKind: "MONTHLY", monthlyDueDay: 28,
    } });
    const monthStart = h.today.slice(0, 7) + "-01";
    await h.pg.query("UPDATE compliance_requirements SET activated_at=$2::date::timestamp AT TIME ZONE 'Europe/Vienna' WHERE id=$1",
      [rule.id, addAuditMonths(monthStart, -2)]);
    await scheduleComplianceChecks(h.db);
    const read = () => h.pg.query(
      "SELECT id,audit_id,occurrence_key,due_date::text,opens_on::text,status FROM compliance_checks WHERE requirement_id=$1 ORDER BY created_at,occurrence_key",
      [rule.id],
    );
    const { rows: before } = await read();
    assert.equal(before.length, 3);
    await h.pg.query("UPDATE compliance_checks SET status='COMPLETED' WHERE id=$1", [before[0].id]);
    const edit = body => h.call("patch", "/requirements/:id", { params: { id: rule.id }, body });
    assert.equal((await edit({ monthlyDueDay: 3 })).statusCode, 200);
    const { rows: after } = await read();
    assert.deepEqual(after, before.map((check, index) => index
      ? { ...check, due_date: check.due_date.slice(0, 8) + "03" } : { ...check, status: "COMPLETED" }));

    assert.equal((await edit({ scheduleKind: "WEEKLY", weeklyDueDay: 6 })).statusCode, 200);
    await scheduleComplianceChecks(h.db);
    const { rows: switched } = await read();
    const active = switched.filter(check => check.status === "OPEN");
    const moved = switched.find(check => check.id === after[2].id);
    assert.ok(active.some(check => check.id === moved.id));
    assert.match(moved.occurrence_key, /^WEEKLY:/);
    assert.equal(moved.audit_id, null);
    assert.deepEqual(switched.find(check => check.id === after[0].id), after[0]);
    assert.equal(switched.find(check => check.id === after[1].id).status, "SUPERSEDED");
    const weekdays = (await h.pg.query(
      "SELECT DISTINCT EXTRACT(ISODOW FROM due_date)::int AS day FROM compliance_checks WHERE requirement_id=$1 AND status='OPEN'", [rule.id],
    )).rows;
    assert.deepEqual(weekdays, [{ day: 6 }]);

    assert.equal((await edit({ weeklyDueDay: 4 })).statusCode, 200);
    const { rows: movedWeekdays } = await h.pg.query(
      "SELECT DISTINCT EXTRACT(ISODOW FROM due_date)::int AS day FROM compliance_checks WHERE requirement_id=$1 AND status='OPEN'", [rule.id],
    );
    assert.deepEqual(movedWeekdays, [{ day: 4 }]);
  } finally { await h.pg.close(); }
});

test("editing a baseline or fixed deadline moves the live standalone check instead of duplicating it", async () => {
  const h = await setup(async () => ({}));
  try {
    const { body: rule } = await h.call("post", "/requirements", { body: {
      locationId: location, title: "Interval inspection", instructions: "Inspect the entry", expectedResult: "Meets the check",
      scheduleKind: "INTERVAL", intervalMonths: 2,
    } });
    const { rows: [{ id }] } = await h.pg.query(
      `INSERT INTO compliance_checks(requirement_id,location_id,occurrence_key,snapshot,assignee_id,opens_on,due_date)
       VALUES($1,$2,'INTERVAL:'||$4,$3,$5,$4::date,$4::date) RETURNING id`, [rule.id, location, rule, h.today, owner],
    );
    const edit = body => h.call("patch", "/requirements/:id", { params: { id: rule.id }, body });
    const read = () => h.pg.query(
      "SELECT id,occurrence_key,opens_on::text,due_date::text,status FROM compliance_checks WHERE requirement_id=$1",
      [rule.id],
    );
    const lastCheckedOn = addAuditMonths(h.today, -1);
    const due = addAuditMonths(lastCheckedOn, 2);
    assert.equal((await edit({ lastCheckedOn, baselineEvidence: "Recorded date", reminderOffsetsDays: [] })).statusCode, 200);
    const recalculated = { id, occurrence_key: "INTERVAL:" + due, opens_on: due, due_date: due, status: "OPEN" };
    assert.deepEqual((await read()).rows, [recalculated]);

    // Saving an unchanged rule repairs the stale live snapshot from an older deployment.
    await h.pg.query(
      "UPDATE compliance_checks SET opens_on=$2,due_date=$2,snapshot=snapshot-'lastCheckedOn' WHERE id=$1", [id, h.today],
    );
    assert.equal((await edit({ lastCheckedOn })).statusCode, 200);
    assert.deepEqual((await read()).rows, [recalculated]);

    const { rows: [{ id: completedId }] } = await h.pg.query(
      `INSERT INTO compliance_checks(requirement_id,location_id,occurrence_key,snapshot,assignee_id,opens_on,due_date,status)
       VALUES($1,$2,'FIXED:'||$4,$3,$5,$4::date,$4::date,'COMPLETED') RETURNING id`, [rule.id, location, rule, h.today, owner],
    );
    const fixedDate = addAuditMonths(h.today, 2);
    assert.equal((await edit({ scheduleKind: "FIXED", fixedDate, fixedWindowStart: h.today, intervalMonths: null })).statusCode, 200);
    await scheduleComplianceChecks(h.db);
    const { rows: fixedChecks } = await read();
    assert.deepEqual(fixedChecks.find(check => check.id === completedId), {
      id: completedId, occurrence_key: "FIXED:" + h.today, opens_on: h.today, due_date: h.today, status: "COMPLETED",
    });
    assert.deepEqual(fixedChecks.filter(check => check.id !== completedId), [
      { id, occurrence_key: "FIXED:" + fixedDate, opens_on: h.today, due_date: fixedDate, status: "OPEN" },
    ]);
  } finally { await h.pg.close(); }
});

test("an authorized manager can delete an extracted draft without affecting manually retired requirements", async () => {
  const draft = { title: "Parallel games staffing", instructions: "Count the available operators", expectedResult: "Enough operators" };
  const h = await setup(async () => ({ requirements: [draft], unreadableSections: [] }));
  try {
    const { body: { versionId } } = await h.call("post", "/documents", { body: {
      ...pdf, locationId: location, kind: "LICENSE", title: "License",
    } });
    await h.worker.runOnce();
    const { body: { requirements: [extracted] } } = await h.call("get", "/requirements");
    assert.equal(extracted.status, "DRAFT");
    const { body: archived } = await h.call("post", "/requirements", { body: { ...draft, locationId: location, status: "RETIRED" } });
    const { rows: [foreign] } = await h.pg.query(
      "INSERT INTO compliance_requirements(location_id,status,configuration) VALUES($1,'DRAFT',$2) RETURNING id", [secondLocation, draft],
    );
    const remove = (id, user) => h.call("delete", "/requirements/:id", { params: { id }, user });
    const manager = { sub: admin, role: "ADMIN" };
    assert.deepEqual((await remove(extracted.id, { sub: technician, role: "TECHNICIAN" })).body, { error: "COMPLIANCE_MANAGER_REQUIRED" });
    assert.deepEqual((await remove(foreign.id, manager)).body, { error: "LOCATION_FORBIDDEN" });
    const deleted = await remove(extracted.id, manager);
    assert.equal(deleted.statusCode, 200);
    assert.deepEqual(deleted.body, { disposition: "deleted" });
    assert.equal((await remove(extracted.id, manager)).statusCode, 404);
    assert.deepEqual((await h.call("get", "/requirements")).body.requirements.map(row => row.id), [archived.id]);
    assert.deepEqual((await h.call("get", "/versions/:id/changes", { params: { id: versionId } })).body.added, []);
    const activation = await h.call("post", "/versions/:id/activate", {
      params: { id: versionId }, body: { requirementIds: [extracted.id] },
    });
    assert.deepEqual(activation.body, { error: "REQUIREMENT_VERSION_MISMATCH" });
    assert.equal((await h.pg.query("SELECT id FROM compliance_requirements WHERE id=$1", [extracted.id])).rowCount, 0);
    assert.equal((await h.pg.query("SELECT id FROM compliance_requirements WHERE id=$1", [foreign.id])).rowCount, 1);
  } finally { await h.pg.close(); }
});

test("deletion cancels open audit work and reminders while retaining completed evidence and frozen reports", async () => {
  let photoReviews = 0;
  const rendered = [];
  const h = await setup(async () => {
    photoReviews++;
    return { verdict: "ACCEPTED", explanation: "Evidence verified." };
  }, { renderReport: async payload => { rendered.push(payload); return Buffer.from("%PDF-1.7\nfixture"); } });
  try {
    const { body: { versionId } } = await h.call("post", "/documents", { body: {
      ...pdf, locationId: location, kind: "LICENSE", title: "License",
    } });
    const { body: requirement } = await h.call("post", "/requirements", { body: {
      locationId: location, versionId, title: "Door condition", instructions: "Inspect the door", expectedResult: "Undamaged",
      evidenceTypes: ["PHOTO"], assigneeId: technician, monthlyDueDay: 1, reminderTime: "00:00",
    } });
    const activate = () => h.call("post", "/versions/:id/activate", {
      params: { id: versionId }, body: { requirementIds: [requirement.id] },
    });
    await activate();
    const previousMonth = addAuditMonths(h.today.slice(0, 7) + "-01", -1).slice(0, 7);
    await h.pg.query("UPDATE compliance_requirements SET activated_at=$2::date + time '12:00' WHERE id=$1", [requirement.id, previousMonth + "-01"]);
    // Create the two months' checks without queuing extraction or reviewing evidence.
    await scheduleComplianceChecks(h.db);
    const list = month => h.call("get", "/checks", { query: { locationId: location, month } });
    const { body: { audit: previousAudit, checks: [done] } } = await list(previousMonth);
    const { body: { audit: currentAudit, checks: currentChecks } } = await list();
    const open = currentChecks.find(check => check.id !== done.id);
    const submit = check => h.call("post", "/checks/:id/submit", {
      params: { id: check.id }, user: { sub: technician, role: "TECHNICIAN" },
      body: { checkedOn: h.today, evidence: [photo] },
    });
    assert.equal((await submit(done)).body.status, "PENDING_AI");
    await h.pg.query("UPDATE compliance_document_versions SET extraction_status='READY' WHERE id=$1", [versionId]);
    await h.worker.runOnce();
    assert.equal(photoReviews, 1);
    const reportParams = { params: { id: previousAudit.id } };
    assert.equal((await h.call("post", "/audits/:id/finalize", { ...reportParams, body: { recipientId: admin } })).statusCode, 202);
    assert.equal((await submit(open)).body.status, "PENDING_AI");
    const { rows: [proof] } = await h.pg.query(
      `SELECT e.id FROM compliance_evidence e JOIN compliance_submissions s ON s.id=e.submission_id WHERE s.check_id=$1`, [open.id],
    );
    await h.pg.query(
      `INSERT INTO compliance_notifications(check_id,audit_id,recipient_id,event_key,message,sent_at)
       VALUES($1,NULL,$3,'fixture:check-pending','Reminder',NULL),
             ($1,NULL,$3,'fixture:check-sent','Sent reminder',now()),
             (NULL,$2,$3,'fixture:monthly-pending','Monthly reminder',NULL)`, [open.id, currentAudit.id, technician],
    );
    const requirementParams = { params: { id: requirement.id } };
    const remove = () => h.call("delete", "/requirements/:id", requirementParams);
    assert.deepEqual((await remove()).body, { disposition: "retired" });
    assert.deepEqual((await remove()).body, { disposition: "retired" });
    assert.deepEqual((await h.call("get", "/requirements")).body.requirements, []);
    assert.equal((await h.call("patch", "/requirements/:id", { ...requirementParams, body: { status: "ACTIVE" } })).statusCode, 404);
    assert.deepEqual((await activate()).body, { error: "REQUIREMENT_VERSION_MISMATCH" });
    assert.deepEqual((await submit(open)).body, { error: "CHECK_NOT_ACCEPTING_SUBMISSIONS" });
    const downloaded = await h.call("get", "/evidence/:id/file", { params: proof });
    assert.equal(Buffer.from(downloaded.body).toString("base64"), photo.contentBase64);

    // The canceled occurrence cannot block the previous period or reappear in the next audit.
    await h.pg.query("UPDATE compliance_checks SET occurrence_key='canceled_fixture' WHERE id=$1", [open.id]);
    await h.worker.runOnce();
    assert.equal(photoReviews, 1);
    assert.deepEqual((await list()).body.checks, []);
    assert.equal((await h.pg.query("SELECT status FROM compliance_checks WHERE id=$1", [open.id])).rows[0].status, "SUPERSEDED");
    const { body: { checks: [completed], audit: { report } } } = await list(previousMonth);
    assert.equal(completed.id, done.id);
    assert.equal(completed.status, "COMPLETED");
    assert.equal(completed.submissions[0].evidence[0].verdict, "ACCEPTED");
    assert.equal(report.status, "READY");
    assert.equal(rendered[0].checks[0].documentTitle, "License");
    assert.equal(rendered[0].checks[0].evidence[0].photoBase64, photo.contentBase64);
    assert.equal((await h.pg.query("SELECT id FROM compliance_checks WHERE requirement_id=$1", [requirement.id])).rowCount, 2);
    const { rows: notifications } = await h.pg.query("SELECT event_key FROM compliance_notifications WHERE event_key LIKE 'fixture:%'");
    assert.deepEqual(notifications, [{ event_key: "fixture:check-sent" }]);
  } finally { await h.pg.close(); }
});

test("a license check retains all proofs and agent verdicts, then schedules six months from the accepted check", async () => {
  const answers = ["REWORK", "NONCOMPLIANT", "ACCEPTED"];
  const positions = [];
  const h = await setup(async (op, input) => {
    if (op === "extractRequirements") {
      assert.equal(input.filename, pdf.filename);
      return {
        requirements: [{
          title: "Sound test", sourceReference: "Page 2 § 4", instructions: "Inspect the sound equipment.",
          expectedResult: "Attach the measurement and a readable photo.", evidenceTypes: ["QR", "PHOTO", "READING"],
          scheduleKind: "INTERVAL", intervalMonths: 6, photoCriteria: null,
        }],
        unreadableSections: ["Page 7"],
      };
    }
    assert.equal(op, "evaluatePhoto");
    assert.deepEqual(input.criteria, ["Display and asset label visible"]);
    positions.push(input.title);
    return { verdict: answers.shift(), explanation: "Evidence reviewed against the criterion." };
  });
  try {
    const posted = await h.call("post", "/documents", { body: { ...pdf, locationId: location, kind: "LICENSE", title: "License" } });
    assert.equal(posted.statusCode, 201);
    const versionId = posted.body.versionId;
    assert.equal(posted.body.extractionStatus, "QUEUED");
    await h.worker.runOnce();
    const docs = await h.call("get", "/documents");
    assert.equal(docs.body.documents[0].versions[0].extractionStatus, "READY");
    assert.deepEqual(docs.body.documents[0].versions[0].unreadableSections, ["Page 7"]);
    const req = (await h.call("get", "/requirements")).body.requirements[0];
    assert.equal(req.status, "DRAFT");
    assert.deepEqual(req.photoCriteria, []);
    const lastCheckedOn = addAuditMonths(h.today, -7);
    const edited = await h.call("patch", "/requirements/:id", {
      params: { id: req.id },
      body: { lastCheckedOn, baselineEvidence: "Recorded sound report A-01", assigneeId: technician,
        escalationUserId: owner, reminderTime: "00:00", escalateAfterDays: 0, expectedQrCode: qr, requiresReview: true,
        photoCriteria: ["Display and asset label visible"] },
    });
    assert.equal(edited.statusCode, 200);
    assert.equal(edited.body.expectedAssetId, asset);
    await h.call("post", "/versions/:id/activate", { params: { id: versionId }, body: { requirementIds: [req.id] } });
    await h.worker.runOnce();
    const deliveries = h.telegram.length;
    assert.ok(deliveries >= 2);
    await h.worker.runOnce();
    assert.equal(h.telegram.length, deliveries);
    const user = { sub: technician, role: "TECHNICIAN" };
    const list = () => h.call("get", "/checks", { user });
    const { body: { checks: [check] } } = await list();
    assert.equal(check.dueDate, addAuditMonths(lastCheckedOn, 6));
    assert.equal(check.overdue, true);
    assert.deepEqual((await h.call("get", "/checks", { user: { sub: operator, role: "OPERATOR" } })).body.checks, []);
    const submit = evidence => h.call("post", "/checks/:id/submit", { user, params: { id: check.id }, body: { checkedOn: h.today, evidence } });
    const reading = { type: "READING", value: "65 dB" };
    assert.deepEqual((await submit([reading])).body, { error: "REQUIRED_EVIDENCE_MISSING" });
    assert.deepEqual((await submit([reading, photo, { type: "QR", value: "unrelated URL" }])).body, { error: "INVALID_INVENTORY_QR" });
    for (const status of ["REWORK", "NONCOMPLIANT", "UNDER_REVIEW"]) {
      assert.equal((await submit([reading, photo, { type: "QR", value: qr }])).body.status, "PENDING_AI");
      await h.worker.runOnce();
      assert.equal((await list()).body.checks[0].status, status);
    }
    assert.deepEqual(positions, ["Sound test", "Sound test", "Sound test"]);
    const history = (await list()).body.checks[0].submissions;
    assert.deepEqual(history.map(submission => submission.evidence.find(item => item.type === "PHOTO").verdict), ["ACCEPTED", "NONCOMPLIANT", "REWORK"]);
    const reviewed = await h.call("post", "/checks/:id/review", { params: { id: check.id }, body: { accept: true } });
    assert.equal(reviewed.body.status, "COMPLETED");
    const upcoming = (await list()).body.upcoming[0];
    assert.equal(upcoming.dueDate, addAuditMonths(h.today, 6));
    const completion = (await h.pg.query("SELECT checked_on::text FROM compliance_checks WHERE id=$1", [check.id])).rows[0];
    assert.equal(completion.checked_on, h.today);
    const revisedVersion = (await h.call("post", "/documents/:id/versions", { params: { id: posted.body.documentId }, body: pdf })).body;
    await h.worker.runOnce();
    const revisionParams = { params: { id: revisedVersion.versionId } };
    const beforeEdit = (await h.call("get", "/versions/:id/changes", revisionParams)).body;
    assert.equal(beforeEdit.modified.length, 1);
    const revision = (await h.call("get", "/requirements")).body.requirements.find(item => item.versionId === revisedVersion.versionId);
    await h.call("patch", "/requirements/:id", {
      params: { id: revision.id }, body: { photoCriteria: ["Display and asset label visible"] },
    });
    const unchanged = (await h.call("get", "/versions/:id/changes", revisionParams)).body;
    assert.deepEqual(unchanged, { baselineVersionId: versionId, added: [], modified: [], removed: [] });
    await h.call("post", "/versions/:id/activate", { ...revisionParams, body: { requirementIds: [revision.id] } });
    await h.worker.runOnce();
    const restoredSchedule = (await list()).body.upcoming[0];
    assert.equal(restoredSchedule.requirementId, revision.id);
    assert.equal(restoredSchedule.dueDate, upcoming.dueDate);
  } finally {
    await h.pg.close();
  }
});

test("a replacement version retains past checks and supersedes outstanding checks from the previous version", async () => {
  const h = await setup(async () => {
    throw new Error("router offline");
  });
  try {
    const { body: first } = await h.call("post", "/documents", { body: { ...pdf, locationId: location, kind: "INTERNAL", title: "Procedure" } });
    const create = versionId => h.call("post", "/requirements", { body: {
      versionId, locationId: location, title: "Check", instructions: "Check all doors", expectedResult: "All doors close",
      evidenceTypes: ["COMMENT"], monthlyDueDay: 31,
    } });
    const requirement = (await create(first.versionId)).body;
    const activate = (id, requirementId) => h.call("post", "/versions/:id/activate", { params: { id }, body: { requirementIds: [requirementId] } });
    await activate(first.versionId, requirement.id);
    await h.worker.runOnce();
    const { body: { checks: [check] } } = await h.call("get", "/checks");
    assert.equal(check.status, "OPEN");
    assert.equal(check.requirement.versionId, first.versionId);
    const { body: next } = await h.call("post", "/documents/:id/versions", { params: { id: first.documentId }, body: pdf });
    const replacement = (await create(next.versionId)).body;
    await activate(next.versionId, replacement.id);
    await h.worker.runOnce();
    const after = await h.call("get", "/checks");
    assert.equal(after.body.checks.find(item => item.id === check.id).status, "SUPERSEDED");
    assert.equal(after.body.checks.find(item => item.requirementId === replacement.id).status, "OPEN");
    const docs = await h.call("get", "/documents");
    assert.equal(docs.body.documents[0].activeVersionId, next.versionId);
    assert.ok(docs.body.documents[0].versions.some(version => version.extractionError === "AGENT_UNAVAILABLE"));
  } finally {
    await h.pg.close();
  }
});

test("manager can reassign and change reminders for an open check", async () => {
  const h = await setup(async () => assert.fail("no AI required"));
  try {
    const requirement = (await h.call("post", "/requirements", { body: {
      locationId: location, title: "Monthly checklist", instructions: "Read", expectedResult: "Pass",
      assigneeId: technician, evidenceTypes: ["READING"],
    } })).body;
    await h.worker.runOnce();
    const previousUser = { sub: technician, role: "TECHNICIAN" };
    const nextUser = { sub: operator, role: "OPERATOR" };
    const original = (await h.call("get", "/checks", { user: previousUser })).body.checks[0];
    assert.ok(original);
    const update = await h.call("patch", "/requirements/:id", {
      params: { id: requirement.id }, body: { assigneeId: operator, reminderTime: "17:23", repeatHours: 2 },
    });
    assert.equal(update.statusCode, 200);
    assert.deepEqual((await h.call("get", "/checks", { user: previousUser })).body.checks, []);
    const reassigned = (await h.call("get", "/checks", { user: nextUser })).body.checks[0];
    assert.equal(reassigned.id, original.id);
    assert.equal(reassigned.assigneeId, operator);
    assert.equal(reassigned.requirement.reminderTime, "17:23");
    assert.equal(reassigned.requirement.repeatHours, 2);
  } finally { await h.pg.close(); }
});

test("phone capture delivers validated proof to its desktop draft and closes on submission", async () => {
  const h = await setup(async () => ({ verdict: "REWORK", explanation: "Take a wider photo." }));
  try {
    const user = { sub: technician, role: "TECHNICIAN" };
    const requirement = await h.call("post", "/requirements", { body: {
      locationId: location, title: "Sound test", instructions: "Inspect the speaker", expectedResult: "Working sound",
      evidenceTypes: ["PHOTO", "QR", "READING"], photoCriteria: ["Show the full speaker"],
      assigneeId: technician, expectedQrCode: qr,
    } });
    assert.equal(requirement.statusCode, 201);
    await h.worker.runOnce();
    const { id } = (await h.call("get", "/checks", { user })).body.checks[0];
    const desktop = (method, path = "", options = {}) => h.call(method, `/checks/:id/capture${path}`, { params: { id }, user, ...options });
    const phone = (method, token, body) => h.call(method, "/capture", { headers: { authorization: `Capture ${token}` }, body });
    assert.deepEqual((await desktop("get")).body, { items: [], expiresAt: null });
    assert.equal((await desktop("post", "", { user: { sub: operator, role: "OPERATOR" } })).statusCode, 403);
    assert.equal((await phone("get", "invalid")).statusCode, 410);

    const { body: first } = await desktop("post");
    assert.match(first.token, /^[A-Za-z0-9_-]{43}$/);
    const stored = (await h.pg.query("SELECT token_hash FROM compliance_capture_sessions WHERE check_id=$1", [id])).rows[0];
    assert.match(stored.token_hash, /^[a-f0-9]{64}$/);
    assert.notEqual(stored.token_hash, first.token);
    const opened = await phone("get", first.token);
    assert.equal(opened.headers["Cache-Control"], "private, no-store");
    assert.deepEqual(opened.body, { checkId: id, title: "Sound test", locationName: "Vienna", photoCriteria: ["Show the full speaker"],
      evidenceTypes: ["PHOTO", "QR"], items: [], expiresAt: first.expiresAt });
    assert.equal((await phone("put", first.token, { type: "FILE", ...pdf })).body.error, "CAPTURE_EVIDENCE_NOT_REQUIRED");
    assert.equal((await phone("put", first.token, { type: "QR", value: "unknown" })).body.error, "INVALID_INVENTORY_QR");
    const staged = (await phone("put", first.token, photo)).body.items[0];
    const photoRequest = expectedId => ({ params: { id, type: "PHOTO" }, query: { expectedId } });
    const file = await desktop("get", "/:type/file", photoRequest(staged.id));
    assert.equal(file.headers["Content-Type"], "image/png");
    assert.deepEqual(file.body, Buffer.from(photo.contentBase64, "base64"));
    assert.deepEqual((await desktop("get", "", { user: { sub: admin, role: "ADMIN" } })).body.items, []);

    await h.pg.query("UPDATE compliance_capture_sessions SET expires_at=now()-interval '1 second' WHERE check_id=$1", [id]);
    assert.equal((await phone("get", first.token)).body.error, "CAPTURE_LINK_EXPIRED");
    const { body: renewed } = await desktop("post");
    assert.notEqual(renewed.token, first.token);
    assert.equal(renewed.items[0].id, staged.id);
    await h.pg.query("UPDATE users SET is_active=false WHERE id=$1", [technician]);
    assert.equal((await phone("put", renewed.token, photo)).statusCode, 410);
    await h.pg.query("UPDATE users SET is_active=true WHERE id=$1", [technician]);
    const { body: replaced } = await phone("put", renewed.token, { ...photo, filename: "other.png" });
    const newPhoto = replaced.items[0];
    assert.notEqual(newPhoto.id, staged.id);
    for (const [method, path] of [["get", "/:type/file"], ["delete", "/:type"]]) {
      const stale = await desktop(method, path, photoRequest(staged.id));
      assert.equal(stale.statusCode, 409);
      assert.equal(stale.body.error, "CAPTURE_EVIDENCE_CHANGED");
    }
    const removed = await desktop("delete", "/:type", photoRequest(newPhoto.id));
    assert.deepEqual(removed.body.items, []);
    const { body: uploadedAgain } = await phone("put", renewed.token, { ...photo, filename: "other.png" });
    const { body: complete } = await phone("put", renewed.token, { type: "QR", value: qr });
    const newQr = complete.items.find(item => item.type === "QR");
    const submit = (captureEvidenceId, actor = user) => h.call("post", "/checks/:id/submit", {
      params: { id }, user: actor, body: { checkedOn: h.today, evidence: [
        { type: "PHOTO", captureEvidenceId }, { type: "QR", captureEvidenceId: newQr.id }, { type: "READING", value: "80 dB" },
      ] },
    });
    assert.equal((await submit(staged.id)).body.error, "CAPTURE_EVIDENCE_CHANGED");
    assert.equal((await submit(uploadedAgain.items[0].id, { sub: admin, role: "ADMIN" })).body.error, "CAPTURE_EVIDENCE_CHANGED");
    const submitted = await submit(uploadedAgain.items[0].id);
    assert.equal(submitted.statusCode, 201);
    assert.equal(submitted.body.status, "PENDING_AI");
    assert.deepEqual((await desktop("get")).body, { items: [], expiresAt: null });
    assert.equal((await phone("put", renewed.token, photo)).statusCode, 410);
    await h.worker.runOnce();
    const [check] = (await h.call("get", "/checks", { user })).body.checks;
    assert.equal(check.status, "REWORK");
    assert.equal(check.submissions[0].evidence.find(item => item.type === "PHOTO").filename, "other.png");
    assert.equal((await submit(uploadedAgain.items[0].id)).body.error, "CAPTURE_EVIDENCE_CHANGED");
    assert.equal((await phone("get", renewed.token)).statusCode, 410);
  } finally { await h.pg.close(); }
});

test("an audit phone pair follows authorized checks and never attaches stale uploads to the new selection", async () => {
  const h = await setup(async () => ({ verdict: "ACCEPTED", explanation: "Enough evidence." }));
  try {
    const user = { sub: technician, role: "TECHNICIAN" };
    const month = h.today.slice(0, 7);
    for (const [title, type] of [["Door photo", "PHOTO"], ["Device tag", "QR"], ["Notes", "COMMENT"]]) {
      const created = await h.call("post", "/requirements", { body: {
        locationId: location, title, instructions: "Inspect the entry", expectedResult: "Meets the check",
        evidenceTypes: [type], assigneeId: technician,
      } });
      assert.equal(created.statusCode, 201);
    }
    await h.worker.runOnce();
    const checks = (await h.call("get", "/checks", { user })).body.checks;
    const [photoCheck, qrCheck, commentCheck] = ["Door photo", "Device tag", "Notes"]
      .map(title => checks.find(check => check.requirement.title === title));
    const create = checkId => h.call("post", "/audit-capture", { user, body: { locationId: location, month, checkId } });
    const select = (pairId, checkId, actor = user, revision) => h.call("patch", "/audit-capture/:id", {
      user: actor, params: { id: pairId }, body: { checkId, ...(revision === undefined ? {} : { revision }) },
    });
    const phone = (method, token, body) => h.call(method, "/capture", { headers: { authorization: `Capture ${token}` }, body });
    const { body: pair } = await create(null);
    assert.match(pair.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(pair.revision, 0);
    assert.deepEqual((await phone("get", pair.token)).body, {
      checkId: null, title: null, locationName: "Vienna", photoCriteria: [], evidenceTypes: [], items: [], expiresAt: pair.expiresAt,
      pairRevision: 0, canAdvance: true, checkStatus: null, photoFeedback: [],
    });
    assert.equal((await select(pair.id, photoCheck.id, { sub: admin, role: "ADMIN" })).statusCode, 404);

    const nextMonth = addAuditMonths(h.today, 1);
    const { rows: [outsideMonth] } = await h.pg.query(
      `INSERT INTO compliance_checks(requirement_id,location_id,audit_id,occurrence_key,snapshot,assignee_id,opens_on,due_date)
       SELECT requirement_id,location_id,audit_id,'next_month_fixture',snapshot,assignee_id,opens_on,$2
       FROM compliance_checks WHERE id=$1 RETURNING id`, [photoCheck.id, nextMonth],
    );
    const { rows: [outsideLocation] } = await h.pg.query(
      `INSERT INTO compliance_checks(requirement_id,location_id,occurrence_key,snapshot,assignee_id,opens_on,due_date)
       SELECT requirement_id,$2,'other_location_fixture',snapshot,assignee_id,opens_on,due_date
       FROM compliance_checks WHERE id=$1 RETURNING id`, [photoCheck.id, secondLocation],
    );
    for (const candidate of [outsideMonth.id, outsideLocation.id]) {
      assert.equal((await select(pair.id, candidate)).body.error, "COMPLIANCE_CHECK_NOT_FOUND");
    }

    const selected = await select(pair.id, photoCheck.id, user, 5);
    assert.equal(selected.body.checkId, photoCheck.id);
    assert.equal(selected.body.revision, 5);
    for (const staleRevision of [4, 5]) {
      assert.deepEqual((await select(pair.id, qrCheck.id, user, staleRevision)).body, selected.body);
    }
    assert.equal((await phone("get", pair.token)).body.title, "Door photo");
    assert.equal((await phone("put", pair.token, photo)).body.error, "CAPTURE_CHECK_CHANGED");
    const photoProof = (await phone("put", pair.token, { ...photo, checkId: photoCheck.id })).body.items[0];
    assert.equal(photoProof.type, "PHOTO");
    await select(pair.id, qrCheck.id);
    assert.deepEqual((await phone("get", pair.token)).body.evidenceTypes, ["QR"]);
    const stale = await phone("put", pair.token, { ...photo, checkId: photoCheck.id });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.body.error, "CAPTURE_CHECK_CHANGED");
    const qrProof = (await phone("put", pair.token, { type: "QR", value: qr, checkId: qrCheck.id })).body.items[0];
    assert.equal(qrProof.type, "QR");

    await select(pair.id, commentCheck.id);
    const noCapture = (await phone("get", pair.token)).body;
    assert.equal(noCapture.title, "Notes");
    assert.deepEqual(noCapture.evidenceTypes, []);
    await select(pair.id, photoCheck.id);
    assert.equal((await phone("get", pair.token)).body.items[0].id, photoProof.id);
    const submitted = await h.call("post", "/checks/:id/submit", {
      params: { id: photoCheck.id }, user,
      body: { checkedOn: h.today, evidence: [{ type: "PHOTO", captureEvidenceId: photoProof.id }] },
    });
    assert.equal(submitted.statusCode, 201);
    assert.deepEqual((await phone("get", pair.token)).body.evidenceTypes, []);
    await select(pair.id, qrCheck.id);
    assert.equal((await phone("get", pair.token)).body.items[0].id, qrProof.id);

    const { body: replacement } = await create(qrCheck.id);
    assert.notEqual(replacement.id, pair.id);
    assert.equal(replacement.revision, 0);
    assert.equal((await phone("get", pair.token)).statusCode, 410);
    assert.equal((await select(pair.id, null)).body.error, "AUDIT_CAPTURE_NOT_FOUND");
    assert.equal((await phone("get", replacement.token)).body.items[0].id, qrProof.id);
    const disconnected = await h.call("delete", "/audit-capture/:id", { user, params: { id: replacement.id } });
    assert.equal(disconnected.statusCode, 204);
    assert.equal((await phone("get", replacement.token)).statusCode, 410);
  } finally { await h.pg.close(); }
});

test("the paired phone can advance within its audit and read only the latest submitted photo feedback", async () => {
  let verdict = "REWORK";
  const h = await setup(async () => ({ verdict, explanation: verdict === "REWORK" ? "The lower hinge is out of frame." : "The hinge is visible." }));
  try {
    const user = { sub: technician, role: "TECHNICIAN" };
    const month = h.today.slice(0, 7);
    for (const [title, type, assigneeId] of [
      ["01 Door photo", "PHOTO", technician], ["02 Not assigned", "PHOTO", operator],
      ["03 Not open", "PHOTO", technician], ["04 Desktop notes", "COMMENT", technician],
    ]) {
      assert.equal((await h.call("post", "/requirements", { body: {
        locationId: location, title, instructions: "Inspect the entry", expectedResult: "Meets the check",
        evidenceTypes: [type], assigneeId,
      } })).statusCode, 201);
    }
    await h.worker.runOnce();
    const checks = (await h.call("get", "/checks", { user })).body.checks;
    const [photoCheck, notOpen, notes] = ["01 Door photo", "03 Not open", "04 Desktop notes"]
      .map(title => checks.find(check => check.requirement.title === title));
    await h.pg.query("UPDATE compliance_checks SET opens_on=$2::date+1 WHERE id=$1", [notOpen.id, h.today]);

    const { body: pair } = await h.call("post", "/audit-capture", { user, body: { locationId: location, month, checkId: null } });
    const phone = (method, path, body) => h.call(method, path, { headers: { authorization: `Capture ${pair.token}` }, body });
    const advance = (checkId, revision) => phone("post", "/capture/next", { checkId, revision });
    const status = (actor = user) => h.call("get", "/audit-capture/:id", { user: actor, params: { id: pair.id } });
    const select = checkId => h.call("patch", "/audit-capture/:id", { user, params: { id: pair.id }, body: { checkId } });
    assert.equal((await status({ sub: admin, role: "ADMIN" })).statusCode, 404);
    const { body: first } = await advance(null, 0);
    assert.equal(first.checkId, photoCheck.id);
    assert.equal(first.pairRevision, 1);
    assert.equal(first.canAdvance, true);
    assert.deepEqual((await status()).body, { id: pair.id, checkId: photoCheck.id, expiresAt: pair.expiresAt, revision: 1 });
    assert.equal((await advance(null, 0)).body.error, "CAPTURE_CHECK_CHANGED");

    await select(notes.id);
    await select(photoCheck.id);
    const upload = revision => phone("put", "/capture", { ...photo, checkId: photoCheck.id, revision });
    assert.equal((await upload(1)).body.error, "CAPTURE_CHECK_CHANGED");
    const { body: current } = await upload(3);
    assert.equal(current.items.length, 1);
    assert.deepEqual(current.photoFeedback, []);

    const submit = evidence => h.call("post", "/checks/:id/submit", {
      params: { id: photoCheck.id }, user, body: { checkedOn: h.today, evidence },
    });
    assert.equal((await submit([{ type: "PHOTO", captureEvidenceId: current.items[0].id }])).statusCode, 201);
    const view = async () => (await phone("get", "/capture")).body;
    assert.equal((await view()).checkStatus, "PENDING_AI");
    await h.worker.runOnce();
    const rejected = await view();
    assert.equal(rejected.checkStatus, "REWORK");
    assert.deepEqual(rejected.photoFeedback, [{ verdict: "REWORK", explanation: "The lower hinge is out of frame." }]);

    assert.equal((await submit([photo])).statusCode, 201);
    assert.deepEqual((await view()).photoFeedback, [{ verdict: null, explanation: null }]);
    verdict = "ACCEPTED";
    await h.worker.runOnce();
    const accepted = await view();
    assert.equal(accepted.checkStatus, "COMPLETED");
    assert.deepEqual(accepted.photoFeedback, [{ verdict: "ACCEPTED", explanation: "The hinge is visible." }]);

    const { body: next } = await advance(photoCheck.id, 3);
    assert.equal(next.checkId, notes.id);
    assert.equal(next.pairRevision, 4);
    assert.equal(next.checkStatus, "OPEN");
    assert.equal(next.canAdvance, false);
    assert.deepEqual(next.photoFeedback, []);
    assert.deepEqual((await advance(notes.id, 4)).body, next);
    assert.equal((await status()).body.checkId, notes.id);
  } finally { await h.pg.close(); }
});

test("desktop and paired phone collect twelve photos and the audit enforces the current minimum", async () => {
  const evaluations = [];
  const h = await setup(async (operation, input) => {
    evaluations.push({ operation, input });
    if (evaluations.length === 1) throw new Error("Temporary inference failure");
    return { verdict: "REWORK", explanation: "The cash-desk camera cannot be identified across the set" };
  });
  try {
    const { body: rule } = await h.call("post", "/requirements", { body: {
      locationId: location, title: "Room photos", instructions: "Photograph every angle", expectedResult: "All surfaces are visible",
      evidenceTypes: ["PHOTO", "FILE"], minPhotos: 10,
    } });
    await scheduleComplianceChecks(h.db);
    const check = (await h.call("get", "/checks")).body.checks[0];
    const { body: pair } = await h.call("post", "/audit-capture", { body: { locationId: location, month: h.today.slice(0, 7), checkId: check.id } });
    const desktop = body => h.call("put", "/checks/:id/capture/photo", { params: { id: check.id }, body });
    const phone = (method, body) => h.call(method, "/capture", { headers: { authorization: `Capture ${pair.token}` }, body });
    const photos = Array.from({ length: 12 }, (_, i) => ({ ...photo, filename: `angle-${i + 1}.png`, uploadId: randomUUID() }));
    for (const [index, item] of photos.entries()) {
      const upload = index < 6 ? await desktop(item) : await phone("put", { ...item, checkId: check.id, revision: pair.revision });
      assert.equal(upload.body.items.length, index + 1);
    }
    assert.equal((await desktop(photos[0])).body.items.length, 12);
    assert.equal((await phone("delete", { photoId: photos[11].uploadId, checkId: check.id, revision: pair.revision })).body.items.length, 11);
    assert.equal((await phone("put", { ...photos[11], checkId: check.id, revision: pair.revision })).body.items.length, 12);
    await h.call("patch", "/requirements/:id", { params: { id: rule.id }, body: { minPhotos: 12 } });
    assert.equal((await phone("get")).body.minPhotos, 12);
    const submit = items => h.call("post", "/checks/:id/submit", { params: { id: check.id }, body: {
      checkedOn: h.today, evidence: [...items.map(item => ({ type: "PHOTO", captureEvidenceId: item.uploadId })), { type: "FILE", ...pdf }],
    } });
    assert.equal((await submit(photos.slice(0, 11))).body.error, "MORE_PHOTOS_REQUIRED");
    assert.equal((await submit(photos)).body.status, "PENDING_AI");
    await h.worker.runOnce({ drainPhotos: true });
    const pending = (await h.call("get", "/checks")).body.checks[0];
    assert.equal(pending.status, "PENDING_AI");
    assert.equal(pending.submissions[0].photoReview.verdict, null);
    await h.pg.query("UPDATE compliance_evidence SET next_attempt_at=now() WHERE submission_id=$1", [pending.submissions[0].id]);
    await h.worker.runOnce({ drainPhotos: true });
    const reviewed = (await h.call("get", "/checks")).body.checks[0];
    assert.equal(reviewed.status, "REWORK");
    assert.equal(reviewed.canOverridePhotoVerdict, true);
    assert.equal(evaluations.length, 2);
    assert.equal(evaluations[1].operation, "evaluatePhotoSet");
    assert.equal(evaluations[1].input.images.length, 12);
    const submission = reviewed.submissions[0];
    assert.equal(submission.evidence.filter(item => item.type === "PHOTO" && !item.verdict).length, 12);
    assert.equal(submission.photoReview.verdict, "REWORK");
    const mobile = (await phone("get")).body;
    assert.equal(mobile.photoCount, 12);
    assert.deepEqual(mobile.photoReview, submission.photoReview);
    assert.deepEqual(mobile.photoFeedback, []);
    const accepted = await h.call("post", "/checks/:id/review", { params: { id: check.id },
      body: { accept: true, photoOverrideSubmissionId: submission.id, comment: "The camera is on photo 7" } });
    assert.equal(accepted.body.status, "COMPLETED");
    assert.deepEqual((await h.call("get", "/checks")).body.checks[0].submissions[0].photoReview, submission.photoReview);
  } finally { await h.pg.close(); }
});

test("an overdue check does not block the monthly report and is recorded at its original deadline", async () => {
  const payloads = [];
  const h = await setup(async () => ({}), {
    renderReport: async payload => { payloads.push(payload); return Buffer.from("%PDF-1.7\nfixture"); },
  });
  try {
    const monthStart = addAuditMonths(h.today.slice(0, 7) + "-01", -1);
    const { body: rule } = await h.call("post", "/requirements", { body: {
      locationId: location, title: "Overdue protocol", instructions: "Submit the protocol", expectedResult: "Protocol attached",
      zoneId: zone, evidenceTypes: ["FILE"], monthlyDueDay: 1,
    } });
    await h.pg.query("UPDATE compliance_requirements SET activated_at=$2::date + time '12:00' WHERE id=$1", [rule.id, monthStart]);
    await scheduleComplianceChecks(h.db);
    const list = async () => (await h.call("get", "/checks", { query: { locationId: location, month: monthStart.slice(0, 7) } })).body;
    const { audit: period, checks: [check] } = await list();
    assert.equal(check.overdue, true);
    assert.equal(period.reportCanFinalize, true);
    const finalize = await h.call("post", "/audits/:id/finalize", { params: { id: period.id } });
    assert.equal(finalize.statusCode, 202);
    assert.equal((await list()).checks[0].status, "OPEN");
    const submitted = await h.call("post", "/checks/:id/submit", { params: { id: check.id },
      body: { checkedOn: h.today, evidence: [{ type: "FILE", ...pdf }] } });
    assert.equal(submitted.body.status, "COMPLETED");
    await h.worker.runOnce();
    assert.equal(payloads.length, 1);
    assert.deepEqual(payloads[0].checks, [{ title: "Overdue protocol", zoneName: "VR", dueDate: monthStart, overdue: true }]);
    assert.equal((await list()).audit.report.status, "READY");
  } finally { await h.pg.close(); }
});

test("future standalone checks stay scheduled while the report can close before later windows open", async () => {
  const h = await setup(async () => ({}));
  try {
    const { rows: [{ tomorrow }] } = await h.pg.query("SELECT ($1::date+1)::text AS tomorrow", [h.today]);
    const monthStart = tomorrow.slice(0, 7) + "-01";
    const intervalDate = addAuditMonths(h.today, 6);
    const make = async fields => (await h.call("post", "/requirements", { body: {
      locationId: location, instructions: "Inspect the equipment", expectedResult: "Test passed", ...fields,
    } })).body;
    const completeRule = await make({ title: "Completed work" });
    const next = await make({ title: "Upcoming work window", scheduleKind: "FIXED", fixedDate: tomorrow,
      fixedWindowStart: tomorrow, reminderOffsetsDays: [1] });
    const later = await make({ title: "Unscheduled future work", scheduleKind: "FIXED", fixedDate: tomorrow,
      fixedWindowStart: tomorrow, reminderOffsetsDays: [] });
    const interval = await make({ title: "VR interval", scheduleKind: "INTERVAL", intervalMonths: 6,
      lastCheckedOn: h.today, baselineEvidence: "Prior report attached" });
    await scheduleComplianceChecks(h.db);
    const { rows: [{ id: auditId }] } = await h.pg.query(
      `INSERT INTO compliance_monthly_audits(location_id,month) VALUES($1,$2)
       ON CONFLICT(location_id,month) DO UPDATE SET month=excluded.month RETURNING id`, [location, monthStart],
    );
    const { rows: [{ id: completed }] } = await h.pg.query(
      `INSERT INTO compliance_checks(requirement_id,location_id,audit_id,occurrence_key,snapshot,assignee_id,opens_on,due_date,status,checked_on,completed_at)
       VALUES($1,$2,$3,'completed-fixture',$4,$5,$6,$7,'COMPLETED',$6,now()) RETURNING id`,
      [completeRule.id, location, auditId, completeRule, owner, h.today, tomorrow],
    );
    await h.pg.query(
      "UPDATE compliance_checks SET status='COMPLETED',checked_on=$2,completed_at=now() WHERE requirement_id=$1",
      [completeRule.id, h.today],
    );
    const { rows: [{ id: future }] } = await h.pg.query(
      `INSERT INTO compliance_checks(requirement_id,location_id,occurrence_key,snapshot,assignee_id,opens_on,due_date)
       VALUES($1,$2,'INTERVAL:'||$4,$3,$5,$4::date-7,$4::date) RETURNING id`, [interval.id, location, interval, intervalDate, owner],
    );
    const { body: current } = await h.call("get", "/checks");
    assert.ok(!current.checks.some(check => check.id === future));
    assert.equal(current.upcoming.find(item => item.checkId === future)?.dueDate, intervalDate);
    const { body: upcomingMonth } = await h.call("get", "/checks", { query: { locationId: location, month: intervalDate.slice(0, 7) } });
    assert.ok(upcomingMonth.checks.some(check => check.id === future));
    const { body: reportMonth } = await h.call("get", "/checks", { query: { locationId: location, month: monthStart.slice(0, 7) } });
    assert.equal(reportMonth.audit.reportCanFinalize, true);
    const finalized = await h.call("post", "/audits/:id/finalize", { params: { id: auditId } });
    assert.equal(finalized.statusCode, 202);
    const { rows: [{ check_ids }] } = await h.pg.query("SELECT check_ids FROM compliance_audit_reports WHERE audit_id=$1", [auditId]);
    assert.ok(check_ids.includes(completed));
    const { rows: futureRows } = await h.pg.query("SELECT id,requirement_id,status FROM compliance_checks WHERE requirement_id=ANY($1)",
      [[next.id, later.id, interval.id]]);
    assert.equal(futureRows.length, 2);
    assert.ok(futureRows.every(check => check.status === "OPEN" && !check_ids.includes(check.id)));
  } finally { await h.pg.close(); }
});

test("closing a location audit freezes its zoned checks, saves PDF proof and delivers once to the selected linked administrator", async () => {
  const payloads = [], deliveries = [];
  const pdfOutput = Buffer.from("%PDF-1.7\nfixture");
  const h = await setup(async () => ({ verdict: "ACCEPTED", explanation: "Этикетка видна" }), {
    renderReport: async payload => { payloads.push(payload); return pdfOutput; },
    sendReport: async (...args) => { deliveries.push(args); return { message_id: 17 }; },
  });
  try {
    const body = { locationId: location, title: "Чистота", instructions: "Убрать пол", expectedResult: "Чистый пол",
      zoneId: zone, evidenceTypes: ["PHOTO", "READING"], assigneeId: technician };
    const wrongZone = await h.call("post", "/requirements", { body: { ...body, zoneId: foreignZone } });
    assert.deepEqual(wrongZone.body, { error: "INVALID_COMPLIANCE_ZONE" });
    const created = await h.call("post", "/requirements", { body });
    assert.equal(created.body.zoneName, "VR");
    await h.worker.runOnce();
    const data = (await h.call("get", "/checks")).body;
    assert.equal(data.audit.reportCanFinalize, false);
    assert.equal(data.checks[0].requirement.zoneId, zone);
    const params = { id: data.audit.id };
    const finalize = recipientId => h.call("post", "/audits/:id/finalize", { params, body: { recipientId } });
    assert.equal((await finalize(admin)).body.error, "AUDIT_CHECKS_INCOMPLETE");
    await h.call("post", "/checks/:id/submit", { params: { id: data.checks[0].id },
      user: { sub: technician, role: "TECHNICIAN" },
      body: { checkedOn: h.today, evidence: [photo, { type: "READING", value: "Проверено" }] } });
    await h.worker.runOnce();
    assert.equal((await h.call("get", "/checks")).body.audit.reportCanFinalize, true);
    assert.equal((await finalize(technician)).body.error, "INVALID_REPORT_RECIPIENT");
    const queued = await finalize(admin);
    assert.equal(queued.statusCode, 202);
    assert.equal(queued.body.telegramStatus, "WAITING_LINK");
    assert.equal((await finalize(owner)).body.recipientId, admin);

    await h.worker.runOnce();
    assert.equal(payloads.length, 1);
    assert.equal(payloads[0].location, "Vienna");
    assert.equal(payloads[0].checks[0].zoneName, "VR");
    assert.equal(payloads[0].checks[0].evidence.find(item => item.type === "PHOTO").photoBase64, photo.contentBase64);
    assert.equal(payloads[0].checks[0].evidence.find(item => item.type === "PHOTO").explanation, "Этикетка видна");
    assert.equal(deliveries.length, 0);
    const download = await h.call("get", "/audits/:id/report", { params });
    assert.deepEqual(download.body, pdfOutput);
    assert.equal(download.headers["Content-Type"], "application/pdf");
    assert.equal((await h.call("get", "/audits/:id/report", { params, user: { sub: technician, role: "TECHNICIAN" } })).statusCode, 403);

    await h.call("post", "/requirements", { body: { ...body, title: "Новая проверка", zoneId: null } });
    await h.worker.runOnce();
    assert.equal((await h.call("get", "/checks")).body.checks.length, 1);
    await h.pg.query("INSERT INTO telegram_connections VALUES($1,102)", [admin]);
    const retry = await h.call("post", "/audits/:id/report/retry", { params });
    assert.equal(retry.statusCode, 202);
    await h.worker.runOnce();
    await h.worker.runOnce();
    assert.equal(payloads.length, 1);
    assert.equal(deliveries.length, 1);
    assert.equal(Number(deliveries[0][0]), 102);
    assert.deepEqual(Buffer.from(deliveries[0][1]), pdfOutput);
    assert.match(deliveries[0][2], /^questcontrol-audit-.*\.pdf$/);
    assert.equal((await h.call("get", "/checks")).body.audit.report.telegramStatus, "SENT");
    assert.equal((await h.call("post", "/audits/:id/report/retry", { params })).body.error, "REPORT_ALREADY_SENT");
  } finally { await h.pg.close(); }
});
