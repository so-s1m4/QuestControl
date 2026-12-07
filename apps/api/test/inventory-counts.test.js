import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import express from "express";
import { PGlite } from "@electric-sql/pglite";
import { createDueInventoryCounts, parseInventoryQr, registerInventoryCounts } from "../src/inventory-counts.js";

const migration = name => readFile(new URL(`../../../infra/postgres/migrations/${name}.sql`, import.meta.url), "utf8");
const standaloneMigration = "050-standalone-inventory-assets";
const categoryMigration = "051-electronics-inventory-categories";
const photo = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0xff, 0xd9]).toString("base64");

async function createDatabase(t, { standalone = true } = {}) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE roles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL);
    CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), display_name text NOT NULL,
      role_id uuid REFERENCES roles(id),is_active boolean NOT NULL DEFAULT true);
    CREATE TABLE locations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL,timezone text NOT NULL);
    CREATE TABLE rooms(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), location_id uuid NOT NULL REFERENCES locations(id), name text NOT NULL);
    CREATE TABLE user_locations(user_id uuid REFERENCES users(id),location_id uuid REFERENCES locations(id));
    CREATE TABLE telegram_connections(user_id uuid REFERENCES users(id),chat_id bigint);
    CREATE TABLE sessions(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
    CREATE TABLE games(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
  `);
  for (const file of ["024a-inventory-items", "025-session-inventory", "043-electronics-inventory", "046-inventory-zones"]) await db.exec(await migration(file));
  if (standalone) {
    await db.exec(await migration(standaloneMigration));
    await db.exec(await migration(categoryMigration));
    await db.exec(await migration("055-inventory-count-phone-links"));
    await db.exec(await migration("056-inventory-report-signatures"));
    await db.exec(await migration("057-inventory-registration-photo"));
    await db.exec(await migration("058-inventory-count-evidence"));
    await db.exec(await migration("030-documents"));
  }
  await db.exec(`
    INSERT INTO roles(name) VALUES ('TECHNICIAN'), ('OWNER');
    INSERT INTO users(display_name,role_id) SELECT 'Team ' || name,id FROM roles;
    INSERT INTO locations(name,timezone) VALUES ('Club Wien','Europe/Vienna'),('Club Other','Europe/Vienna');
    INSERT INTO rooms(location_id,name) SELECT id, 'Zone ' || name FROM locations;
    INSERT INTO user_locations(user_id,location_id)
      SELECT u.id,l.id FROM users u JOIN roles r ON u.role_id=r.id CROSS JOIN locations l
      WHERE r.name='TECHNICIAN' AND l.name='Club Wien';
    INSERT INTO telegram_connections(user_id,chat_id) SELECT user_id,123 FROM user_locations;
    INSERT INTO inventory_items(location_id,name,category)
      SELECT id,'VR headset','Электроника' FROM locations WHERE name='Club Wien';
  `);
  const { rows: [location, foreignLocation] } = await db.query("SELECT id FROM locations ORDER BY name DESC");
  const { rows: [item] } = await db.query("SELECT id FROM inventory_items");
  const { rows: [zone, foreignZone] } = await db.query("SELECT id FROM rooms ORDER BY name DESC");
  const { rows: [technician, owner] } = await db.query("SELECT id FROM users ORDER BY display_name DESC");
  const pool = { query: (...args) => db.query(...args), connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
  return { db, pool, location: location.id, foreignLocation: foreignLocation.id, item: item.id, zone: zone.id, foreignZone: foreignZone.id, technician: technician.id, owner: owner.id };
}

test("monthly inventory catches up and preserves a stable snapshot with month-end dates", async t => {
  const { db, pool, location, zone, technician } = await createDatabase(t);
  await db.query(`INSERT INTO inventory_count_schedules(location_id,assignee_id,start_month,start_day,due_day,reminder_hour)
    VALUES($1,$2,'2026-01-01',25,31,9)`, [location, technician]);
  const { rows: [headset] } = await db.query(`INSERT INTO inventory_assets(location_id,name,expected_storage,created_at,zone_id)
    VALUES($1,'VR headset','Shelf 1','2026-01-05',$2) RETURNING id`, [location, zone]);
  const january = new Date("2026-01-25T10:00:00Z");
  await createDueInventoryCounts(pool, january);
  await db.query("UPDATE rooms SET name='Renamed zone' WHERE id=$1", [zone]);
  await db.query("UPDATE inventory_assets SET expected_storage='Shelf 2' WHERE id=$1", [headset.id]);
  await db.query(`INSERT INTO inventory_assets(location_id,name,expected_storage,created_at)
    VALUES($1,'VR headset','Shelf 3','2026-02-05')`, [location]);
  const recovery = new Date("2026-04-26T10:00:00Z");
  await createDueInventoryCounts(pool, recovery);
  await createDueInventoryCounts(pool, recovery);
  await db.query("DELETE FROM rooms WHERE id=$1", [zone]);
  assert.equal((await db.query("SELECT zone_id FROM inventory_assets WHERE id=$1", [headset.id])).rows[0].zone_id, null);
  const { rows: snapshots } = await db.query(`SELECT c.period::text,e.expected_zone_id,e.expected_zone_name
    FROM inventory_count_entries e JOIN inventory_counts c ON c.id=e.count_id WHERE e.asset_id=$1 ORDER BY c.period`, [headset.id]);
  assert.deepEqual(snapshots.map(snapshot => snapshot.expected_zone_id), [zone, zone, zone, zone]);
  assert.deepEqual(snapshots.map(snapshot => snapshot.expected_zone_name), ["Zone Club Wien", "Renamed zone", "Renamed zone", "Renamed zone"]);
  const { rows } = await db.query(`SELECT c.period::text, (c.due_at AT TIME ZONE c.timezone)::date::text AS expires,
    array_agg(e.expected_storage ORDER BY e.expected_storage) AS places
    FROM inventory_counts c JOIN inventory_count_entries e ON e.count_id=c.id GROUP BY c.id ORDER BY c.period`);
  assert.deepEqual(rows, [
    { period: "2026-01-01", expires: "2026-02-01", places: ["Shelf 1"] },
    { period: "2026-02-01", expires: "2026-03-01", places: ["Shelf 2", "Shelf 3"] },
    { period: "2026-03-01", expires: "2026-04-01", places: ["Shelf 2", "Shelf 3"] },
    { period: "2026-04-01", expires: "2026-05-01", places: ["Shelf 2", "Shelf 3"] },
  ]);
  await db.exec(await migration("024a-inventory-items"));
  await db.exec(await migration("043-electronics-inventory"));
  await db.exec(await migration("046-inventory-zones"));
  assert.equal((await db.query("SELECT count(*)::integer AS total FROM inventory_counts")).rows[0].total, 4);
});

test("the standalone migration preserves legacy QR, evidence and inventory history when stock is changed", async t => {
  const { db, location, item, zone } = await createDatabase(t, { standalone: false });
  const { rows: [asset] } = await db.query(`INSERT INTO inventory_assets(item_id,zone_id,expected_storage,label_scanned_at)
    VALUES($1,$2,'Shelf 1',now()) RETURNING id,qr_token`, [item, zone]);
  const { rows: [inactive] } = await db.query(`INSERT INTO inventory_items(location_id,name,category,is_active)
    VALUES($1,'Retired headset','Электроника',false) RETURNING id`, [location]);
  const { rows: [retiredAsset] } = await db.query(`INSERT INTO inventory_assets(item_id,expected_storage)
    VALUES($1,'Shelf 2') RETURNING id`, [inactive.id]);
  const { rows: [check] } = await db.query(`INSERT INTO inventory_asset_checks(asset_id,qr_token,mime_type,photo,verdict)
    VALUES($1,$2,'image/jpeg',$3,'ACCEPTED') RETURNING id`, [asset.id, asset.qr_token, Buffer.from(photo, "base64")]);
  const { rows: [count] } = await db.query(`INSERT INTO inventory_counts(location_id,period,timezone,starts_at,due_at,reminder_hour,completed_at)
    VALUES($1,'2026-01-01','Europe/Vienna','2026-01-01','2026-01-08',9,'2026-01-02') RETURNING id`, [location]);
  await db.query(`INSERT INTO inventory_count_entries(count_id,asset_id,item_name,expected_storage,status,method)
    VALUES($1,$2,'Headset at count time','Shelf 1','FOUND','QR')`, [count.id, asset.id]);

  await db.exec(await migration(standaloneMigration));
  assert.equal((await db.query("SELECT retired_at IS NOT NULL AS retired FROM inventory_assets WHERE id=$1", [retiredAsset.id])).rows[0].retired, true);
  const { rows: [duringDeploy] } = await db.query(`INSERT INTO inventory_assets(item_id,expected_storage)
    VALUES($1,'Shelf 3') RETURNING name,location_id`, [item]);
  assert.deepEqual(duringDeploy, { name: "VR headset", location_id: location });
  await db.query("UPDATE inventory_items SET name='Different stock name',is_active=false WHERE id=$1", [item]);
  await db.query("DELETE FROM inventory_items WHERE id=$1", [item]);

  assert.deepEqual((await db.query(`SELECT id,qr_token,name,location_id,item_id,zone_id,label_scanned_at IS NOT NULL AS scanned,
    retired_at IS NOT NULL AS retired FROM inventory_assets WHERE id=$1`, [asset.id])).rows, [
    { ...asset, name: "VR headset", location_id: location, item_id: null, zone_id: zone, scanned: true, retired: false },
  ]);
  assert.deepEqual((await db.query("SELECT id,verdict FROM inventory_asset_checks WHERE asset_id=$1", [asset.id])).rows, [
    { id: check.id, verdict: "ACCEPTED" },
  ]);
  assert.deepEqual((await db.query("SELECT item_name,status,method FROM inventory_count_entries WHERE count_id=$1 AND asset_id=$2", [count.id, asset.id])).rows, [
    { item_name: "Headset at count time", status: "FOUND", method: "QR" },
  ]);
});

test("equipment without a stock position immediately updates the latest open count in its location", async t => {
  const { db, pool, location, zone, technician, owner } = await createDatabase(t);
  await db.query("DELETE FROM inventory_items");
  await db.query(
    `INSERT INTO inventory_counts(location_id,assignee_id,period,timezone,starts_at,due_at,reminder_hour,completed_at)
     SELECT l.id,$2,m.period,'Europe/Vienna',m.period,m.period+7,9,
       CASE WHEN m.finished THEN m.period+6 END
     FROM locations l CROSS JOIN (VALUES
       ('2026-01-01'::date,false),('2026-02-01'::date,false),('2026-03-01'::date,true)
     ) AS m(period,finished)
     WHERE l.id=$1 OR m.period='2026-02-01'`,
    [location, technician],
  );
  let handler;
  const app = {
    post(path, ...handlers) { if (path === "/inventory/electronics/assets") handler = handlers.at(-1); },
    get() {}, patch() {}, delete() {}, put() {},
  };
  registerInventoryCounts(app, { db: pool, auth() {}, locationAllowed: async (_, id) => id === location, audit: async () => {} });
  async function register(expectedStorage, zoneId) {
    const response = { set() {}, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; } };
    await handler(
      { user: { role: "OWNER", sub: owner }, body: { locationId: location, name: "VR headset", expectedStorage, zoneId } },
      response,
      error => { throw error; },
    );
    assert.equal(response.statusCode, 201);
    assert.ok(parseInventoryQr(response.body.qr_code));
    return response.body.id;
  }
  const asset = await register("Shelf 4", zone);
  const { rows } = await db.query(
    `SELECT c.location_id,c.period::text,e.asset_id,e.item_name,e.expected_storage,e.expected_zone_id,
       e.expected_zone_name,e.status FROM inventory_count_entries e JOIN inventory_counts c ON c.id=e.count_id`,
  );
  assert.deepEqual(rows, [{
    location_id: location, period: "2026-02-01", asset_id: asset, item_name: "VR headset", expected_storage: "Shelf 4",
    expected_zone_id: zone, expected_zone_name: "Zone Club Wien", status: "UNACCOUNTED",
  }]);
  await db.query("UPDATE inventory_counts SET completed_at=now() WHERE location_id=$1 AND completed_at IS NULL", [location]);
  const later = await register("Shelf 5");
  assert.deepEqual((await db.query("SELECT name,location_id,item_id FROM inventory_assets WHERE id=$1", [later])).rows, [
    { name: "VR headset", location_id: location, item_id: null },
  ]);
  assert.equal((await db.query("SELECT id FROM inventory_items")).rowCount, 0);
  assert.equal((await db.query("SELECT count(*)::integer AS total FROM inventory_count_entries")).rows[0].total, 1);
});

test("electronics categories are location scoped and can be assigned or cleared independently of the count", async t => {
  const { db, pool, location, foreignLocation, zone, technician, owner } = await createDatabase(t);
  const { rows: [count] } = await db.query(
    `INSERT INTO inventory_counts(location_id,assignee_id,period,timezone,starts_at,due_at,reminder_hour)
     VALUES($1,$2,'2026-01-01','Europe/Vienna','2026-01-01','2026-01-08',9) RETURNING id`, [location, technician],
  );
  const handlers = new Map();
  const app = Object.fromEntries(["get", "post", "patch", "put", "delete"].map(method => [method, (path, ...routes) => {
    handlers.set(`${method} ${path}`, routes.at(-1));
  }]));
  const base = "/inventory/electronics";
  registerInventoryCounts(app, {
    db: pool, auth() {}, locationAllowed: async (req, id) => req.user.role === "OWNER" || id === location,
    audit: async () => {},
  });
  async function call(method, path, expectedStatus, { role = "TECHNICIAN", body, params, query = { locationId: location } } = {}) {
    const response = {
      statusCode: 200, set() {}, status(code) { this.statusCode = code; return this; },
      json(result) { this.body = result; }, end() {},
    };
    await handlers.get(`${method} ${base}${path}`)(
      { user: { role, sub: role === "OWNER" ? owner : technician }, body, params, query }, response,
      error => { response.status(error.status || 500).json({ error: error.message }); },
    );
    assert.equal(response.statusCode, expectedStatus, JSON.stringify(response.body));
    return response.body;
  }
  const createCategory = (name, status, locationId = location, role) =>
    call("post", "/categories", status, { role, body: { locationId, name } });
  assert.deepEqual((await call("get", "", 200)).categories, []);
  const vr = await createCategory(" VR ", 201);
  assert.equal(vr.name, "VR");
  assert.equal((await createCategory("vr", 409)).error, "CATEGORY_ALREADY_EXISTS");
  const cameras = await createCategory("Камеры", 201);
  assert.equal((await createCategory("VR", 403, foreignLocation)).error, "LOCATION_FORBIDDEN");
  assert.equal((await createCategory("VR", 403, location, "OPERATOR")).error, "FORBIDDEN");
  assert.equal((await createCategory("VR", 404, "00000000-0000-4000-8000-000000000000", "OWNER")).error, "LOCATION_NOT_FOUND");
  const foreign = await createCategory("VR", 201, foreignLocation, "OWNER");
  assert.notEqual(foreign.id, vr.id);

  const assetData = { locationId: location, zoneId: zone, name: "Standalone headset", expectedStorage: "Shelf 1" };
  assert.equal((await call("post", "/assets", 400, { body: { ...assetData, categoryId: foreign.id } })).error, "CATEGORY_NOT_IN_LOCATION");
  const asset = await call("post", "/assets", 201, { body: { ...assetData, categoryId: vr.id } });
  assert.ok(parseInventoryQr(asset.qr_code));
  const countEntry = async () => (await db.query(
    "SELECT asset_id,item_name FROM inventory_count_entries WHERE count_id=$1", [count.id],
  )).rows;
  assert.deepEqual(await countEntry(), [{ asset_id: asset.id, item_name: assetData.name }]);
  const board = await call("get", "", 200);
  assert.deepEqual(board.categories.map(category => category.id).sort(), [vr.id, cameras.id].sort());
  assert.deepEqual(board.assets.map(({ category_id, category_name }) => [category_id, category_name]), [[vr.id, "VR"]]);
  assert.deepEqual((await call("get", "", 200, { role: "OWNER", query: { locationId: foreignLocation } })).categories, [foreign]);

  const edit = (body, status) => call("patch", "/assets/:assetId", status, { params: { assetId: asset.id }, body });
  assert.equal((await edit({ categoryId: foreign.id }, 400)).error, "CATEGORY_NOT_IN_LOCATION");
  await edit({ categoryId: cameras.id }, 204);
  await edit({ expectedStorage: "Shelf 2" }, 204);
  assert.equal((await call("get", "", 200)).assets[0].category_name, "Камеры");
  await edit({ categoryId: null }, 204);
  assert.deepEqual((await call("get", "", 200)).assets.map(({ category_id, category_name }) => [category_id, category_name]), [[null, null]]);
  assert.deepEqual(await countEntry(), [{ asset_id: asset.id, item_name: assetData.name }]);
});

test("inventory routes require scan before photo and support scoped, idempotent monthly QR reconciliation", async t => {
  const { db, pool, location, foreignLocation, item, zone, foreignZone, technician, owner } = await createDatabase(t);
  const app = express();
  const photos = [];
  const reminders = [];
  const reportPayloads = [];
  app.use(express.json());
  const { runOnce } = registerInventoryCounts(app, {
    db: pool,
    auth(req, res, next) {
      const isOwner = req.get("x-role") === "OWNER";
      req.user = { role: isOwner ? "OWNER" : "TECHNICIAN", sub: isOwner ? owner : technician };
      next();
    },
    async locationAllowed(req, id, client = pool) {
      if (req.user.role === "OWNER") return true;
      return (await client.query("SELECT 1 FROM user_locations WHERE user_id=$1 AND location_id=$2", [req.user.sub, id])).rows.length > 0;
    },
    audit: async () => {},
    runAi: async (operation, input) => {
      photos.push({ operation, input });
      return { verdict: "ACCEPTED", explanation: "Виден шлем и наклеенная этикетка." };
    },
    telegramEnabled: () => true,
    sendTelegram: async (recipient, message) => reminders.push({ recipient, message }),
    renderReport: async payload => {
      reportPayloads.push(payload);
      return Buffer.from("%PDF-test");
    },
  });
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message }));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const service = `http://127.0.0.1:${server.address().port}/inventory/electronics`;
  async function call(path, status, { method = "GET", body, role = "TECHNICIAN", phoneToken } = {}) {
    const response = await fetch(service + path, {
      method, headers: { "x-role": role, "Content-Type": "application/json",
        ...(phoneToken ? { "X-Inventory-Phone-Token": phoneToken } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const result = status === 204 ? null : response.headers.get("content-type")?.startsWith("application/pdf")
      ? Buffer.from(await response.arrayBuffer()) : await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }
  assert.equal((await call("/assets", 400, { method: "POST", body: {
    locationId: location, name: "Standalone headset", expectedStorage: "Shelf 1", zoneId: foreignZone,
  } })).error, "ZONE_NOT_IN_LOCATION");
  assert.equal((await call("/assets", 403, { method: "POST", body: {
    locationId: foreignLocation, name: "Standalone headset", expectedStorage: "Shelf 1",
  } })).error, "LOCATION_FORBIDDEN");
  assert.equal((await call("/assets", 404, { method: "POST", role: "OWNER", body: {
    locationId: "00000000-0000-4000-8000-000000000000", name: "Standalone headset", expectedStorage: "Shelf 1",
  } })).error, "LOCATION_NOT_FOUND");
  const first = await call("/assets", 201, { method: "POST", body: {
    locationId: location, name: "Standalone headset", expectedStorage: "Shelf 1", zoneId: zone,
  } });
  assert.equal(first.registration_photo_required, false);
  const second = await call("/assets", 201, { method: "POST", body: { itemId: item, expectedStorage: "Shelf 2", registrationPhotoRequired: false } });
  assert.equal(second.registration_photo_required, false);
  const optionalScan = await call(`/assets/${second.id}/scan`, 200, { method: "POST", body: { code: second.qr_code } });
  assert.ok(optionalScan.label_scanned_at);
  assert.equal(optionalScan.registration_photo_required, false);
  const optionalAsset = async () => (await call(`?locationId=${location}`, 200)).assets.find(asset => asset.id === second.id);
  assert.equal((await optionalAsset()).registration_photo_required, false);
  assert.equal((await optionalAsset()).check_id, null);
  await call(`/assets/${second.id}`, 204, { method: "PATCH", body: { registrationPhotoRequired: true } });
  await call(`/assets/${second.id}`, 204, { method: "PATCH", body: { expectedStorage: "Shelf 2" } });
  assert.equal((await optionalAsset()).registration_photo_required, true);
  await call(`/assets/${second.id}`, 204, { method: "PATCH", body: { registrationPhotoRequired: false } });
  assert.equal((await optionalAsset()).registration_photo_required, false);
  assert.deepEqual((await db.query("SELECT item_id FROM inventory_assets WHERE id=$1", [second.id])).rows, [{ item_id: null }]);
  await db.query("DELETE FROM inventory_items WHERE id=$1", [item]);
  assert.equal((await call(`/assets/${first.id}`, 400, { method: "PATCH", body: { zoneId: foreignZone } })).error, "ZONE_NOT_IN_LOCATION");
  assert.ok(parseInventoryQr(first.qr_code));
  assert.notEqual(first.qr_code, second.qr_code);
  const upload = `/assets/${first.id}/photo`;
  assert.equal((await call(upload, 409, { method: "POST", body: { mimeType: "image/jpeg", base64: photo } })).error, "LABEL_SCAN_REQUIRED");
  await call(`/assets/${first.id}/scan`, 409, { method: "POST", body: { code: second.qr_code } });
  await call(`/assets/${first.id}/scan`, 200, { method: "POST", body: { code: first.qr_code } });
  await call(upload, 409, { method: "POST", body: { mimeType: "image/jpeg", base64: photo, photoCode: second.qr_code } });
  const check = await call(upload, 202, { method: "POST", body: { mimeType: "image/jpeg", base64: photo, photoCode: first.qr_code } });
  let results;
  for (let index = 0; index < 15; index += 1) {
    results = await call(`/assets/${first.id}/checks`, 200);
    if (results[0]?.verdict) break;
    await delay(10);
  }
  assert.equal(results[0]?.verdict, "ACCEPTED");
  assert.equal(photos.length, 1);
  assert.equal(photos[0].operation, "evaluatePhoto");
  assert.equal(photos[0].input.base64, photo);
  assert.equal(photos[0].input.title, "Standalone headset");
  const evidence = await fetch(`${service}/assets/${first.id}/checks/${check.id}/photo`);
  assert.equal(evidence.headers.get("content-type"), "image/jpeg");
  assert.equal(Buffer.from(await evidence.arrayBuffer()).toString("base64"), photo);

  await call(`/schedule/${location}`, 204, {
    method: "PUT", role: "OWNER", body: { assigneeId: technician, startDay: 1, dueDay: 1, reminderHour: 0 },
  });
  await runOnce();
  await runOnce();
  assert.equal(reminders.length, 1);
  const board = await call(`?locationId=${location}`, 200);
  assert.equal(board.counts.length, 1);
  assert.deepEqual(board.assets.map(asset => [asset.item_name, asset.zone_id, asset.zone_name]), [
    ["Standalone headset", zone, "Zone Club Wien"], ["VR headset", null, null],
  ]);
  await call(`/assets/${first.id}`, 204, { method: "PATCH", body: { name: "Renamed headset", zoneId: null } });
  assert.equal((await call(`?locationId=${location}`, 200)).assets.find(asset => asset.id === first.id).item_name, "Renamed headset");
  const countUrl = `/counts/${board.counts[0].id}`;
  await call(countUrl + "/close", 409, { method: "POST" });
  assert.equal((await call(countUrl + "/report", 409)).error, "INVENTORY_REPORT_COUNT_OPEN");
  assert.equal((await call("/phone", 410)).error, "PHONE_LINK_EXPIRED");
  const linkPath = countUrl + "/phone-link";
  const original = await call(linkPath, 201, { method: "POST" });
  const phone = await call(linkPath, 201, { method: "POST" });
  assert.notEqual(phone.id, original.id);
  assert.equal((await call("/phone", 410, { phoneToken: original.token })).error, "PHONE_LINK_EXPIRED");
  await call(linkPath + "/" + original.id, 204, { method: "DELETE" });
  const preview = await call("/phone?preview=1", 200, { phoneToken: phone.token });
  assert.equal(preview.entries.length,2);
  assert.equal((await call(countUrl, 200)).phoneLink.connected, false);
  const { remaining, locationName } = await call("/phone", 200, { phoneToken: phone.token });
  assert.equal(locationName, "Club Wien");
  assert.deepEqual(remaining.map(entry => [entry.item_name, entry.expected_zone_name, entry.expected_storage]), [
    ["Standalone headset", "Zone Club Wien", "Shelf 1"], ["VR headset", null, "Shelf 2"],
  ]);
  assert.equal("qr_code" in remaining[0], false);
  assert.deepEqual((await call(countUrl, 200)).phoneLink, { id: phone.id, expiresAt: phone.expiresAt, connected: true });
  assert.equal((await call(countUrl, 200, { role: "OWNER" })).phoneLink, null);
  const foreignAsset = await call("/assets", 201, { method: "POST", role: "OWNER", body: {
    locationId: foreignLocation, name: "Other site asset", expectedStorage: "Other shelf",
  } });
  assert.equal((await call("/phone/scan", 404, {
    method: "POST", phoneToken: phone.token, body: { code: foreignAsset.qr_code },
  })).error, "QR_NOT_IN_COUNT");
  await call(`/assets/${first.id}`, 204, { method: "PATCH", body: { countPhotoRequired: true } });
  const scan = { method: "POST", body: { code: first.qr_code } };
  const requirePhoto = await call("/phone/scan", 200, { ...scan, phoneToken: phone.token });
  assert.equal(requirePhoto.requiresPhoto, true);
  assert.equal((await call("/phone", 200, { phoneToken: phone.token })).checkedCount, 0);
  assert.equal((await call(`/phone/entry/${first.id}`, 409, { method: "POST", phoneToken: phone.token,
    body: { status:"FOUND", note:"Read ID manually" } })).error,"COUNT_PHOTO_REQUIRED");
  assert.equal((await call("/phone/scan", 400, { ...scan, phoneToken: phone.token,
    body:{...scan.body, mimeType:"image/jpeg",base64:"AAAA"} })).error,"INVALID_PHOTO");
  const withEvidence = { ...scan, body:{...scan.body,mimeType:"image/jpeg",base64:photo} };
  assert.equal((await call("/phone/scan", 200, { ...withEvidence, phoneToken: phone.token })).alreadyCounted, false);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM inventory_count_photos WHERE asset_id=$1", [first.id])).rows[0].n,1);
  assert.equal((await call(countUrl,200)).entries.find(e=>e.asset_id===first.id).has_photo,true);
  assert.equal((await call(countUrl + "/scan", 200, scan)).alreadyCounted, true);
  assert.equal((await call(countUrl + "/missing/" + first.id, 409, { method: "POST" })).error, "COUNT_ENTRY_ALREADY_FOUND");
  assert.equal((await call("/phone/missing/" + second.id, 200, { method: "POST", phoneToken: phone.token })).status, "MISSING");
  await call(countUrl + `/entries/${second.id}`, 400, { method: "PATCH", body: { status: "FOUND" } });
  assert.equal((await call("/phone/scan", 200, {
    method: "POST", phoneToken: phone.token, body: { code: second.qr_code },
  })).status, "FOUND");
  const fullyScanned = await call("/phone", 200, { phoneToken: phone.token });
  assert.equal(fullyScanned.checkedCount, 2);
  assert.deepEqual(fullyScanned.remaining, []);
  await db.query("UPDATE users SET is_active=false WHERE id=$1", [technician]);
  assert.equal((await call("/phone", 410, { phoneToken: phone.token })).error, "PHONE_LINK_EXPIRED");
  await db.query("UPDATE users SET is_active=true WHERE id=$1", [technician]);
  await call(linkPath + "/" + phone.id, 204, { method: "DELETE" });
  assert.equal((await call("/phone/scan", 410, { ...scan, phoneToken: phone.token })).error, "PHONE_LINK_EXPIRED");
  const closingPhone = await call(linkPath, 201, { method: "POST" });
  await call(countUrl + `/entries/${first.id}`, 204, { method: "PATCH", body: { status: "MOVED", actualStorage: "Shelf 5" } });
  await call(countUrl + `/entries/${second.id}`, 204, { method: "PATCH", body: { status: "MISSING", note: "Searched storage" } });
  assert.equal((await call("/phone", 200, { phoneToken: closingPhone.token })).remaining[0].status, "MISSING");
  const uncounted = await call("/assets", 201, { method: "POST", body: {
    locationId: location, name: "Retired before scan", expectedStorage: "Shelf 6",
  } });
  assert.equal((await call(countUrl, 200)).entries.find(entry => entry.asset_id === uncounted.id)?.status, "UNACCOUNTED");
  await call(`/assets/${uncounted.id}`, 204, { method: "DELETE", role: "OWNER" });
  await call(`/assets/${first.id}`, 204, { method: "DELETE", role: "OWNER" });
  const prospectiveSigners = await call(countUrl + "/report-signers", 200, { role: "OWNER" });
  assert.deepEqual(prospectiveSigners.technician, {name:"Team TECHNICIAN",uploaded:false});
  assert.deepEqual(prospectiveSigners.administrator, {name:"Team OWNER",uploaded:false});
  await call(countUrl + "/close", 204, { method: "POST" });
  const report = await call(countUrl, 200);
  assert.equal(report.phoneLink, null);
  assert.equal((await call("/phone", 409, { phoneToken: closingPhone.token })).error, "COUNT_ALREADY_CLOSED");
  assert.equal((await call("/phone/scan", 409, { ...scan, phoneToken: closingPhone.token })).error, "COUNT_ALREADY_CLOSED");
  assert.equal(report.count.period, board.counts[0].period);
  assert.ok(report.count.completed_at);
  assert.deepEqual(report.entries.map(entry => [entry.item_name, entry.expected_zone_id, entry.expected_zone_name]), [
    ["Standalone headset", zone, "Zone Club Wien"], ["VR headset", null, null],
  ]);
  assert.deepEqual(report.entries.map(entry => [entry.status, entry.actual_storage, entry.method]), [
    ["MOVED", "Shelf 5", "QR"], ["MISSING", null, "MANUAL"],
  ]);
  assert.equal((await call(countUrl, 200, { role: "OWNER" })).canSignReport, true);
  assert.equal((await call(countUrl + "/report", 200)).toString(), "%PDF-test");
  assert.equal(reportPayloads.at(-1).administrator, null);
  assert.ok(reportPayloads.at(-1).entries.every(entry=>entry.id));
  assert.equal(reportPayloads.at(-1).entries.find(entry => entry.status === "MISSING").note, "Searched storage");
  assert.equal((await call(countUrl + "/report-signature", 409, { method: "POST", role: "OWNER" })).error,
    "INVENTORY_REPORT_SIGNATURE_REQUIRED");
  assert.equal((await call(countUrl + "/report-signature", 403, { method: "POST" })).error, "FORBIDDEN");
  await db.query("INSERT INTO user_signatures(user_id,content_type,image_data) VALUES($1,'image/jpeg',$3),($2,'image/jpeg',$3)",
    [technician, owner, Buffer.from(photo, "base64")]);
  await call(countUrl + "/report-signature", 204, { method: "POST", role: "OWNER" });
  await call(countUrl + "/report", 200);
  assert.deepEqual(reportPayloads.at(-1).technician, { name: "Team TECHNICIAN", mimeType: "image/jpeg", photoBase64: photo });
  assert.deepEqual(reportPayloads.at(-1).administrator, { name: "Team OWNER", mimeType: "image/jpeg", photoBase64: photo });
  assert.equal((await call(countUrl + "/report-signers", 200)).administrator.uploaded, true);
  assert.equal((await call(countUrl, 200, { role: "OWNER" })).canSignReport, false);
  await call(`/assets/${second.id}`, 204, { method: "DELETE", role: "OWNER" });
  assert.deepEqual((await call(countUrl, 200)).entries, report.entries);
  await call(countUrl + "/scan", 409, scan);
});
