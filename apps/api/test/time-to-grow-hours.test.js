import test from "node:test";
import assert from "node:assert/strict";
import { fetchClubHours } from "../src/time-to-grow-hours.js";

test("uses club dates including leap day and keeps exceptions separate from missing hours", async () => {
  const days = await fetchClubHours(async path => {
    assert.equal(path, "/api/admin/clubs/demo/work-hours/schedule?start=2028-02-01&end=2028-02-29");
    return Response.json([
      {date:"2028-02-01",status:"working",workingHours:{start:"17:30",end:"22:00"}},
      {date:"2028-02-02",status:"non-working",exception:{}},
      {date:"2028-02-03",status:"working",workingHours:{start:"bad"}},
      {date:"2028-02-04",status:"unknown"},
      {date:"2028-02-29",status:"working",workingHours:{start:"10:00",end:"18:00"},exception:{}},
      {date:"2028-03-01",status:"weekend"}
    ]);
  }, "demo", "2028-02");
  assert.deepEqual(days, {
    "2028-02-01": {start:"17:30",end:"22:00",exception:false},
    "2028-02-02": {start:null,end:null,exception:true},
    "2028-02-29": {start:"10:00",end:"18:00",exception:true}
  });
});

test("upstream failure never becomes a closed day", async () => {
  await assert.rejects(fetchClubHours(async () => new Response(null,{status:503}), "demo", "2026-12"));
});

test("calendar includes closed dates across March and April", async () => {
  const dates = ["2027-03-31", "2027-04-01", "2027-04-02", "2027-04-03", "2027-04-04"];
  const days = await fetchClubHours(async path => {
    assert.ok(path.endsWith("start=2027-03-01&end=2027-04-11"));
    return Response.json(dates.map(date => ({ date, status: "non-working", exception: {} })));
  }, "demo", "2027-03", true);
  assert.deepEqual(Object.keys(days), dates);
  assert.ok(dates.every(date => days[date].start === null));
});

test("calendar includes previous December and next February in January", async () => {
  await fetchClubHours(async path => {
    assert.ok(path.endsWith("start=2026-12-28&end=2027-02-07"));
    return Response.json([]);
  }, "demo", "2027-01", true);
});
