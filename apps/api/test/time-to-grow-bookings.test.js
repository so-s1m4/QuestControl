import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { z } from "zod";
import { createCheckinToken } from "../src/checkin-links.js";
import { checkinVisitFromBooking } from "../src/checkin-reservations.js";
import { calendarZones, normalizeTimeToGrowBookings } from "../src/time-to-grow-bookings.js";

const clubId = "01js42s5vwvwrx3fme9zvgdj1v";
const bookingId = "01js4ahx79xbw5gd05jy1mmsdw";
const date = "2026-11-28";
const completeBooking = {
  id: bookingId, start: { date, time: "14:00:00" }, end: { time: "15:00:00" },
  owner: { name: "First Team" }, product: { effective_name: "Family Pass" },
  size: 3, order: { total_amount: 0, payment_status: "paid", payment_status_display: "Paid" },
  status: { id: "reserved", name: "Reserved" },
};

test("recovers usable alternative fields without inventing missing times, counts or prices", () => {
  const [complete, alternative, partial, duplicate, empty] = normalizeTimeToGrowBookings({ data: [
    completeBooking,
    {
      id: "other", start_datetime: date + "T18:00:00", end_time: "19:00", status: "reserved",
      customer: { name: "Second Team" }, product_name: "VR", size: "5",
      order: { total_amount: null, total: "69.90", payment_status: "paid" },
      players: [null, { first_name: "Alex", birthday: null }],
    },
    { id: "bad\0id", start: { date: "2026-02-30", time: "25:00" }, size: false, order: { total_amount: "" }, owner: "unknown" },
    { id: bookingId },
    null,
  ] });

  assert.equal(complete.canImport, true);
  assert.equal(complete.canCheckIn, true);
  assert.equal(complete.incomplete, false);
  assert.equal(complete.order.total_amount, 0);
  assert.deepEqual(alternative.start, { date, time: "18:00:00" });
  assert.equal(alternative.size, 5);
  assert.equal(alternative.order.total_amount, 69.9);
  assert.equal(alternative.players[0].first_name, "Alex");
  assert.equal(alternative.canImport, true);
  assert.equal(alternative.canCheckIn, false);
  assert.equal(alternative.incomplete, true);
  assert.deepEqual(partial.start, { date: "", time: "" });
  assert.equal(partial.size, null);
  assert.equal(partial.order.total_amount, null);
  assert.equal(partial.externalId, null);
  assert.equal(partial.canImport, false);
  assert.notEqual(duplicate.rowKey, complete.rowKey);
  assert.equal(empty.incomplete, true);
});

test("unreasonable guest counts remain display-only", () => {
  const [booking] = normalizeTimeToGrowBookings({ data: [{ ...completeBooking, size: 1_000_000_000 }] });
  assert.equal(booking.size, 1_000_000_000);
  assert.equal(booking.canImport, false);
  assert.equal(booking.canCheckIn, false);
});

test("the day and month endpoints keep mixed bookings visible and reserve HTTP 502 for a broken upstream response", async () => {
  const source = await readFile(new URL("../src/server.js", import.meta.url), "utf8");
  const start = source.indexOf('app.get("/time-to-grow/bookings"');
  const route = source.slice(start, source.indexOf("\n});", start) + 4);
  const partial = { id: "incomplete", start: { date }, owner: { name: "Walk-in" } };
  const mixed = { data: [completeBooking, partial, { owner: { name: "Missing date and ID" } }] };
  let upstreamPayload = mixed;
  let handler;
  const snapshots = [];
  let allowed = true;
  let expectedIds = [bookingId, partial.id];
  const dependencies = {
    app: { get: (...args) => { handler = args.at(-1); } }, auth() {}, permit() {}, z,
    db: { async query(sql, args) {
      assert.deepEqual(sql.includes("FROM audit_logs") ? args[0] : args.at(-1), expectedIds);
      return { rows: [] };
    } },
    timeToGrowId: z.string().regex(/^[a-z0-9]{26}$/),
    hasPermission: (_, permission) => permission === "local_sites:open",
    vrPoeltenLocation: async () => ({ external_id: clubId }),
    timeToGrowClubAllowed: async () => allowed,
    timeToGrowConfig: async () => ({ jwt: "configured", paths: { bookings: "day", calendar: "month" } }),
    timeToGrowJwt: null, timeToGrowPath: path => path,
    timeToGrowFetch: async () => ({ ok: true, json: async () => upstreamPayload }),
    normalizeTimeToGrowBookings, createCheckinToken, checkinVisitFromBooking,
    rememberCheckinReservation: async (_, id) => { snapshots.push(id); },
    classifyTimeToGrowProduct: () => ({ zoneName: "VR" }),
    timeToGrowBookingPricing: booking => ({ total: booking.order.total_amount }),
    env: { JWT_ACCESS_SECRET: "test-secret" },
  };
  new Function(...Object.keys(dependencies), route)(...Object.values(dependencies));

  async function request(query) {
    const result = {
      statusCode: 200, status(code) { this.statusCode = code; return this; },
      set(name, value) { this[name] = value; return this; },
      json(body) { this.body = JSON.parse(JSON.stringify(body)); },
    };
    await handler({ query: { clubId, ...query } }, result);
    return result;
  }

  for (const query of [{ date }, { from: "2026-11-01", to: "2026-11-30" }]) {
    const { statusCode, body } = await request(query);
    assert.equal(statusCode, 200);
    assert.equal(body.data.length, 3);
    assert.equal(body.data[0].amountCents, 0);
    assert.equal(body.data[0].canImport, true);
    assert.deepEqual(body.data[0].vrBooking, {ref:{source:"ttg",id:bookingId,clubId,date},canStart:false});
    assert.match(body.data[0].checkInPath, /^\/reception\/checkin\/v2\./);
    assert.equal(body.data[1].customerName, "Walk-in");
    assert.equal(body.data[1].startsAt, "");
    assert.equal(body.data[1].amountCents, null);
    assert.equal(body.data[1].canImport, false);
    assert.equal(body.data[1].canConfirm, true);
    assert.equal(body.data[1].checkInPath, "");
    assert.equal(body.data[2].date, "");
    assert.equal(body.data[2].canConfirm, false);
  }
  assert.deepEqual(snapshots, [bookingId]);

  expectedIds = [bookingId];
  const targeted = await request({ date, bookingId });
  assert.equal(targeted.statusCode, 200);
  assert.equal(targeted["cache-control"], "no-store");
  assert.deepEqual(targeted.body.data.map(booking => booking.id), [bookingId]);
  assert.deepEqual(snapshots, [bookingId]); // A status refresh does not rewrite the reservation snapshots.
  assert.equal((await request({ from: date, to: date, bookingId })).statusCode, 400);
  allowed = false;
  assert.equal((await request({ date, bookingId })).statusCode, 403);
  allowed = true;

  upstreamPayload = { data: [] };
  assert.deepEqual((await request({ date })).body.data, []);
  upstreamPayload = { data: {} };
  const error = await request({ date });
  assert.equal(error.statusCode, 502);
  assert.equal(error.body.error, "TIME_TO_GROW_INVALID_RESPONSE");
});

test("calendar zones survive distinct visit IDs and skip ambiguous or missing bookings", () => {
  const rows = names => normalizeTimeToGrowBookings({data:names.map((name,i) => ({
    id: String(i), start:{date:"2026-12-13",time:"12:00"},size:4,product_name:name
  }))});
  const classify = zoneName => ({zoneName});
  const visits = rows([null, null]);
  visits[0].id = "visit";
  assert.equal(calendarZones(visits, rows(["VR","Krampus"]), classify).size, 0);
  assert.equal(calendarZones(visits, rows(["VR"]), classify).size, 0);
  assert.deepEqual([...calendarZones(visits, rows(["VR","VR"]), classify).values()], ["VR","VR"]);
  assert.equal(calendarZones([visits[0]], rows(["QuestBoxes"]), classify).get(visits[0]), "QuestBoxes");
  assert.equal(visits[0].productName, null);
});
