import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { Server } from "socket.io";
import { io as connect } from "socket.io-client";
import { registerCheckinUpdates } from "../src/checkin-updates.js";

test("check-in signals reach only authorized watchers for the club and booking", { timeout: 5000 }, async () => {
  const server = createServer();
  const io = new Server(server);
  const club = "a".repeat(26);
  const otherClub = "b".repeat(26);
  const booking = "c".repeat(26);
  const notify = registerCheckinUpdates(io, {
    verifyToken: async token => {
      if (token !== "operator" && token !== "reader") throw new Error("invalid token");
      return token;
    },
    canWatch: async (user, clubId) => user === "operator" && clubId === club,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const sockets = [];
  const watch = (token, clubId, bookingId) => {
    const socket = connect(`http://127.0.0.1:${server.address().port}/booking-check-in`, {
      transports: ["websocket"],
      reconnection: false,
      auth: { token, clubId, bookingId },
    });
    sockets.push(socket);
    return socket;
  };
  try {
    const target = watch("operator", club, booking);
    const neighbor = watch("operator", club, "d".repeat(26));
    const denied = [watch("operator", otherClub, booking), watch("reader", club, booking), watch("bad-token", club, booking)];
    await Promise.all([
      once(target, "connect"), once(neighbor, "connect"),
      ...denied.map(async socket => {
        const [error] = await once(socket, "connect_error");
        assert.equal(error.message, "unauthorized");
      }),
    ]);

    let targetSignals = 0;
    let neighborSignals = 0;
    target.on("check-in:changed", () => targetSignals++);
    neighbor.on("check-in:changed", () => neighborSignals++);
    const event = once(target, "check-in:changed");
    notify(otherClub, booking);
    notify(club, booking);
    assert.deepEqual(await event, []);
    // Each marker confirms that any earlier messages on that connection were delivered first.
    const markers = Promise.all([once(target, "test:marker"), once(neighbor, "test:marker")]);
    io.of("/booking-check-in").to(target.id).to(neighbor.id).emit("test:marker");
    await markers;
    assert.equal(targetSignals, 1);
    assert.equal(neighborSignals, 0);
  } finally {
    sockets.forEach(socket => socket.disconnect());
    await io.close();
  }
});
