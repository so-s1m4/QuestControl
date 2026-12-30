import { z } from "zod";
import { krampusRoomId } from "./krampus-power.js";

const startInput = z.object({
  roomId: z.literal(krampusRoomId),
  durationSeconds: z.number().int().min(300).max(14400),
  gameId: z.string().uuid().nullable().optional(),
  bookingId: z.string().uuid().optional(),
  externalBookingId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional(),
  withoutBooking: z.literal(true).optional(),
}).strict().refine(b => [b.bookingId, b.externalBookingId, b.withoutBooking].filter(Boolean).length === 1);

async function location(db) {
  const { rows: [site] } = await db.query(`
    SELECT l.id,l.external_id,coalesce(l.timezone,'Europe/Vienna') timezone,
      to_char(now() AT TIME ZONE coalesce(l.timezone,'Europe/Vienna'),'YYYY-MM-DD') today,
      to_char(now() AT TIME ZONE coalesce(l.timezone,'Europe/Vienna'),'HH24:MI') clock
    FROM rooms r JOIN locations l ON l.id=r.location_id WHERE r.id=$1`, [krampusRoomId]);
  return site;
}

async function reservations(site, fetchBookings) {
  if (!site.external_id) return [];
  const rows = await fetchBookings(site.external_id, site.today);
  return rows.filter(b => b.canImport && b.start.date === site.today &&
    b.status.id === "reserved" && /krampus/i.test(b.productName));
}

const minutes = time => Number(time.slice(0,2))*60 + Number(time.slice(3,5));

export async function bookingOptions(db, fetchBookings) {
  const site = await location(db);
  let unavailable = false;
  const external = await reservations(site, fetchBookings).catch(() => {
    unavailable = true;
    return [];
  });
  const { rows } = await db.query(`
    SELECT b.id,b.external_id,b.external_source,b.players,b.customer_name,
      to_char(b.starts_at AT TIME ZONE $2,'HH24:MI') AS time,
      EXISTS(SELECT 1 FROM sessions WHERE booking_id=b.id AND status<>'CANCELLED') AS used
    FROM bookings b WHERE b.room_id=$1 AND
      ((b.starts_at AT TIME ZONE $2)::date=$3::date OR
        (b.external_source='TIME_TO_GROW' AND b.external_id=ANY($4::text[])))`,
    [krampusRoomId,site.timezone,site.today,external.map(b => b.externalId)]);
  // Never suggest a stale local copy of a cancelled or rescheduled remote visit.
  const used = new Set(rows.filter(b => b.used && b.external_source === "TIME_TO_GROW").map(b => b.external_id));
  const options = [
    ...rows.filter(b => !b.used && b.external_source !== "TIME_TO_GROW").map(b => ({
      bookingId:b.id, time:b.time, players:b.players, name:b.customer_name
    })),
    ...external.filter(b => !used.has(b.externalId)).map(b => ({
      externalBookingId:b.externalId, time:b.start.time.slice(0,5), players:b.size, name:b.owner.name
    }))
  ].sort((a,b) => a.time.localeCompare(b.time));
  const nearby = options.filter(b => Math.abs(minutes(b.time)-minutes(site.clock)) <= 30);
  if (!unavailable && nearby.length === 1) nearby[0].suggested = true;
  return { options, unavailable };
}

function reject(code, status = 409) {
  throw Object.assign(new Error(code), { bookingError:code, status });
}

export async function startKrampusGame({db, fetchBookings, importBooking}, input) {
  const site = await location(db);
  // Refresh outside the transaction. Only the server chooses the club, day and room.
  let external;
  if (input.externalBookingId) {
    const current = await reservations(site, fetchBookings).catch(() => reject("BOOKINGS_UNAVAILABLE",503));
    external = current.find(b => b.externalId === input.externalBookingId);
    if (!external) reject("BOOKING_UNAVAILABLE");
  }

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // Operators can start from multiple tablets. Recheck after acquiring the room lock.
    const room = await client.query("SELECT id FROM rooms WHERE id=$1 AND location_id=$2 FOR UPDATE", [krampusRoomId,site.id]);
    if (!room.rowCount) reject("ROOM_NOT_FOUND",404);
    if ((await client.query("SELECT 1 FROM sessions WHERE room_id=$1 AND status NOT IN ('FINISHED','CANCELLED') LIMIT 1",
      [krampusRoomId])).rowCount) reject("SESSION_EXISTS");

    let booking;
    if (external) {
      const prior = await client.query("SELECT room_id FROM bookings WHERE external_source='TIME_TO_GROW' AND external_id=$1 FOR UPDATE",[external.externalId]);
      if (prior.rowCount && prior.rows[0].room_id !== krampusRoomId) reject("BOOKING_UNAVAILABLE");
      ({ booking } = await importBooking(client,site,external,false));
    } else if (input.bookingId) {
      const result = await client.query(`SELECT * FROM bookings WHERE id=$1 AND room_id=$2
        AND external_source IS DISTINCT FROM 'TIME_TO_GROW'
        AND (starts_at AT TIME ZONE $3)::date=$4::date FOR UPDATE`,
        [input.bookingId,krampusRoomId,site.timezone,site.today]);
      booking = result.rows[0];
    }
    if (!input.withoutBooking && booking?.room_id !== krampusRoomId) reject("BOOKING_UNAVAILABLE");
    if (booking && (await client.query("SELECT 1 FROM sessions WHERE booking_id=$1 AND status<>'CANCELLED' LIMIT 1",
      [booking.id])).rowCount) reject("SESSION_ALREADY_RECORDED");
    const gameId = booking?.game_id ?? input.gameId ?? null;
    if (gameId && !(await client.query("SELECT 1 FROM games WHERE id=$1 AND room_id=$2 AND is_active",[gameId,krampusRoomId])).rowCount)
      reject("GAME_NOT_IN_ZONE",400);
    const { rows:[session] } = await client.query(`INSERT INTO sessions(booking_id,room_id,game_id,status,started_at,remaining_seconds)
      VALUES($1,$2,$3,'RUNNING',clock_timestamp(),$4) RETURNING *`,
      [booking?.id ?? null,krampusRoomId,gameId,input.durationSeconds]);
    if (booking) {
      await client.query(`INSERT INTO session_participants(session_id,person_id,participant_role,category_at_play,age_band_at_play)
        SELECT $1,person_id,participant_role,category_at_booking,age_band_at_booking
        FROM booking_participants WHERE booking_id=$2 ON CONFLICT DO NOTHING`,[session.id,booking.id]);
      session.booking_time = (await client.query("SELECT to_char(starts_at AT TIME ZONE $2,'HH24:MI') AS time FROM bookings WHERE id=$1",
        [booking.id,site.timezone])).rows[0].time;
    }
    await client.query("COMMIT");
    return session;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const handle = fn => (req,res,next) => fn(req,res,next).catch(next);

export function registerKrampusBookings(deps) {
  const {app,db,auth,permit,allowedRoom,fetchBookings,onStarted} = deps;
  const staff = [auth,permit("bookings:read"),permit("sessions:create"), handle(async (req,res,next) => {
    res.set("Cache-Control","private, no-store");
    if (!["OWNER","ADMIN","OPERATOR"].includes(req.user.role) || !await allowedRoom(req,krampusRoomId))
      return res.sendStatus(403);
    next();
  })];
  app.get("/krampus/bookings",...staff,handle(async (req,res) => {
    res.json(await bookingOptions(db,fetchBookings));
  }));
  app.post("/krampus/sessions",...staff,handle(async (req,res) => {
    const input = startInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({error:"INVALID_KRAMPUS_START"});
    try {
      const session = await startKrampusGame(deps,input.data);
      await onStarted(req,session);
      res.status(201).json(session);
    } catch (error) {
      if (!error.bookingError) throw error;
      res.status(error.status).json({error:error.bookingError});
    }
  }));
}
