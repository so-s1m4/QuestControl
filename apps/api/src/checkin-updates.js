import { z } from "zod";

const externalId = z.string().regex(/^[a-z0-9]{26}$/);
const subscription = z.object({
  token: z.string().min(1),
  clubId: externalId,
  bookingId: externalId,
});
const bookingRoom = (clubId, bookingId) => `check-in:${clubId}:${bookingId}`;

export function registerCheckinUpdates(io, { verifyToken, canWatch }) {
  const updates = io.of("/booking-check-in");
  updates.use(async (socket, next) => {
    try {
      const { token, clubId, bookingId } = subscription.parse(socket.handshake.auth);
      const user = await verifyToken(token);
      if (!await canWatch(user, clubId)) return next(new Error("unauthorized"));
      socket.data.bookingRoom = bookingRoom(clubId, bookingId);
      next();
    } catch {
      next(new Error("unauthorized"));
    }
  });
  updates.on("connection", socket => socket.join(socket.data.bookingRoom));
  return (clubId, bookingId) => updates.to(bookingRoom(clubId, bookingId)).emit("check-in:changed");
}
