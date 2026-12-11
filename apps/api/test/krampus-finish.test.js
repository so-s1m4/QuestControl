import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { finishKrampusSession } from "../src/krampus-finish.js";
import { krampusRoomId } from "../src/krampus-power.js";

test("Krampus timer finish", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("CREATE TABLE sessions (id uuid PRIMARY KEY, room_id uuid, status text, ended_at timestamptz)");
  const calls = [];
  const roomAgentRequest = async (...args) => {
    calls.push(args);
    return { success: true };
  };
  async function create(status, roomId = krampusRoomId) {
    const sessionId = crypto.randomUUID();
    await db.query("INSERT INTO sessions(id,room_id,status) VALUES($1,$2,$3)", [sessionId, roomId, status]);
    return { db, sessionId, canCommand: true, roomAgentRequest };
  }

  await t.test("two operators finish the same game, only one reset is sent", async () => {
    const input = await create("RUNNING");
    const results = await Promise.all([finishKrampusSession(input), finishKrampusSession(input)]);
    const [finished] = results.filter(Boolean);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(finished.roomReset, "accepted");
    assert.equal(finished.session.status, "FINISHED");
    assert.ok(finished.session.ended_at);
    assert.deepEqual(calls, [[krampusRoomId, "krampus",
      { operation:"command", command:"ADMIN RESET" }, 8000, { requireIdle:true }]]);
    assert.equal(await finishKrampusSession(input), null);
    assert.equal(calls.length, 1);
  });

  await t.test("a paused timer can finish, but other rooms and closed sessions cannot reset", async () => {
    assert.equal((await finishKrampusSession(await create("PAUSED"))).roomReset, "accepted");
    for (const status of ["CANCELLED","FINISHED","PLANNED"]) {
      assert.equal(await finishKrampusSession(await create(status)), null);
    }
    assert.equal(await finishKrampusSession(await create("RUNNING", crypto.randomUUID())), null);
    assert.equal(calls.length, 2);
  });

  await t.test("session management alone does not grant device control", async () => {
    const input = await create("RUNNING");
    const finished = await finishKrampusSession({ ...input, canCommand:false });
    assert.equal(finished.session.status, "FINISHED");
    assert.equal(finished.roomReset, "forbidden");
    assert.equal(calls.length, 2);
  });

  await t.test("missing acknowledgement never reopens the game or retries a physical command", async () => {
    for (const [result, expected] of [
      [{success:false,error:"AGENT_TIMEOUT"},"unconfirmed"],
      [{success:false,error:"ROOM_IN_USE"},"in_use"],
      [{success:true,result:{ok:false}},"unconfirmed"],
    ]) {
      const input = await create("RUNNING");
      let attempts = 0;
      input.roomAgentRequest = async () => {
        attempts++;
        const { rows } = await db.query("SELECT status FROM sessions WHERE id=$1", [input.sessionId]);
        assert.equal(rows[0].status, "FINISHED");
        return result;
      };
      assert.equal((await finishKrampusSession(input)).roomReset, expected);
      assert.equal(await finishKrampusSession(input), null);
      assert.equal(attempts, 1);
    }
  });
});
