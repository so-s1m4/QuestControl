import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { z } from "zod";

test("dashboard and bookings respect the selected location and intersect it with staff grants", async () => {
  const pg = new PGlite();
  const locationA = "00000000-0000-4000-8000-000000000001";
  const locationB = "00000000-0000-4000-8000-000000000002";
  const staff = "00000000-0000-4000-8000-000000000003";
  try {
    await pg.exec(`
      CREATE TABLE locations (id uuid PRIMARY KEY,name text,timezone text,external_id text);
      CREATE TABLE rooms (id integer PRIMARY KEY,location_id uuid,name text,status text,kind text DEFAULT 'VR');
      CREATE TABLE bookings (id integer PRIMARY KEY,room_id integer,customer_name text,starts_at timestamptz,players integer,amount_cents integer,external_source text);
      CREATE TABLE devices (id integer PRIMARY KEY,room_id integer,status text,last_seen timestamptz);
      CREATE TABLE work_shifts (id integer PRIMARY KEY,user_id uuid,location_id uuid,starts_at timestamptz,ends_at timestamptz,responsibility text);
      CREATE TABLE sessions (id integer PRIMARY KEY,booking_id integer,status text,started_at timestamptz);
      CREATE TABLE user_locations (user_id uuid,location_id uuid);
    `);
    await pg.query("INSERT INTO locations VALUES($1,'Wien','UTC','wien'),($2,'Pölten','UTC','poelten')", [locationA, locationB]);
    await pg.query("INSERT INTO rooms VALUES(1,$1,'Wien VR','ONLINE'),(2,$2,'Pölten VR','OFFLINE')", [locationA, locationB]);
    await pg.query("INSERT INTO user_locations VALUES($1,$2)", [staff, locationA]);
    await pg.query("INSERT INTO work_shifts VALUES(1,$1,$2,now(),now(),'Wien'),(2,$1,$3,now(),now(),'Pölten')", [staff, locationA, locationB]);
    await pg.exec(`
      INSERT INTO bookings VALUES(1,1,'Wien group',now(),3,5000,NULL),(2,2,'Pölten group',now(),7,7000,NULL);
      INSERT INTO devices VALUES(1,1,'ONLINE',now()),(2,2,'OFFLINE',now());
    `);
    const source = await readFile(new URL("../src/server.js", import.meta.url), "utf8");
    const routes = source.slice(source.indexOf("function scopeByLocation"), source.indexOf('app.patch("/bookings/:id/confirmation"'));
    const handlers = new Map();
    const externalLookups = [];
    const dependencies = {
      z, db: pg, app: { get: (path, ...args) => handlers.set(path, args.at(-1)) }, auth() {}, permit() {},
      hasPermission: user => user.role === "OWNER",
      vrPoeltenLocation: async () => ({ id: locationB }),
      isOwner: req => req.user.role === "OWNER",
      dashboardExternalBookings: async locations => { externalLookups.push(locations.map(location => location.id)); return []; },
    };
    new Function(...Object.keys(dependencies), routes)(...Object.values(dependencies));
    async function get(path, role, locationId) {
      const result = {
        statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; },
      };
      await handlers.get(path)({ query: locationId ? { locationId } : {}, user: { role, sub: staff } }, result);
      return result;
    }
    const scoped = (await get("/dashboard", "OWNER", locationB)).body;
    assert.deepEqual(scoped.rooms.map(room => room.name), ["Pölten VR"]);
    assert.deepEqual(scoped.bookings.map(booking => booking.customer_name), ["Pölten group"]);
    assert.deepEqual(scoped.deviceSummary, [{ status: "OFFLINE", total: 1 }]);
    assert.equal(scoped.statistics.customers_30d, 7);
    assert.deepEqual(scoped.myShifts.map(shift => shift.responsibility), ["Pölten"]);
    assert.deepEqual(externalLookups.pop(), [locationB]);
    const forbidden = (await get("/dashboard", "OPERATOR", locationB)).body;
    assert.deepEqual(forbidden.rooms, []);
    assert.deepEqual(forbidden.bookings, []);
    assert.deepEqual(forbidden.myShifts, []);
    assert.deepEqual(externalLookups.pop(), []);
    const all = (await get("/bookings", "OWNER")).body;
    assert.equal(all.find(b => b.location_id === locationA).vrBooking, undefined);
    assert.deepEqual(all.find(b => b.location_id === locationB).vrBooking, {ref:{source:"local",id:2},canStart:true});
    assert.deepEqual((await get("/bookings", "OPERATOR", locationB)).body, []);
    assert.deepEqual((await get("/bookings", "OPERATOR")).body.map(booking => booking.location_id), [locationA]);
    assert.equal((await get("/bookings", "OWNER", "invalid")).statusCode, 400);
  } finally {
    await pg.close();
  }
});
