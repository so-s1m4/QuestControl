import {z} from "zod";

export const bookingRef=z.discriminatedUnion("source",[
  z.object({source:z.literal("local"),id:z.string().uuid()}).strict(),
  z.object({source:z.literal("ttg"),id:z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    clubId:z.string().regex(/^[a-z0-9]{26}$/),date:z.string().date()}).strict()
]);
export function bookingKey(ref){
  return ref.source==="local"?"local:"+ref.id:"ttg:"+ref.clubId+":"+ref.id;
}
export async function verifyBooking(db,location,ref,fetchBookings,classify){
  if(ref.source==="local"){
    return !!(await db.query(`SELECT 1 FROM bookings b JOIN rooms r ON r.id=b.room_id
      WHERE b.id=$1 AND r.location_id=$2 AND r.kind='VR' AND b.external_source IS NULL`,
    [ref.id,location.id])).rowCount;
  }
  if(location.external_id!==ref.clubId)return false;
  const list=await fetchBookings(ref.clubId,ref.date);
  return list.some(b=>b.externalId===ref.id && b.start.date===ref.date && b.productName &&
    classify(b.productName).zoneName==="VR" && !/cancel|deleted/i.test(b.status.id));
}
export function sessionIdOf(result){
  const value=result?.response;
  const id=value && typeof value==="object"?value.id??value.sid:value;
  if(typeof id==="string"&&/^\{[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\}$/i.test(id))return id;
  return (typeof id==="string"||Number.isSafeInteger(id)) && /^[\w.-]{1,128}$/.test(String(id))?String(id):null;
}
export async function bookedLaunch(db,cmd,location,user,gameName,send){
  const saved=await db.query(`INSERT INTO vr_booking_launches
    (nonce,location_id,booking_key,game_id,game_name,stations,mode,minutes,started_by)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(nonce) DO NOTHING`,
    [cmd.nonce,location,bookingKey(cmd.booking),cmd.game,gameName,cmd.stations,cmd.mode,cmd.minutes,user]);
  if(!saved.rowCount)throw Error("CHANGED");
  let result;
  try{result=await send();}
  catch(error){
    const state=["LOGIN","REJECTED"].includes(error.message)?"REJECTED":"UNKNOWN";
    await db.query("UPDATE vr_booking_launches SET state=$2 WHERE nonce=$1",[cmd.nonce,state]);
    throw error;
  }
  await db.query("UPDATE vr_booking_launches SET state='ACCEPTED',external_session_id=$2 WHERE nonce=$1",
    [cmd.nonce,sessionIdOf(result)]);
}

// Some ARVI releases return only an acknowledgement. Only link one fresh,
// unambiguous match, never a session selected just because it is the latest.
export async function reconcileLaunch(db,location){
  await db.query(`WITH candidates AS (
    SELECT b.nonce,l.external_session_id,count(*) OVER(PARTITION BY b.nonce) AS matches,
      count(*) OVER(PARTITION BY l.external_session_id) AS requests
    FROM vr_booking_launches b JOIN vr_session_logs l ON l.location_id=b.location_id
      AND l.raw_start->>'gameId'=b.game_id AND l.stations @> b.stations AND b.stations @> l.stations
      AND l.started_at BETWEEN b.requested_at-interval '2 seconds' AND b.requested_at+interval '45 seconds'
    WHERE b.location_id=$1 AND b.external_session_id IS NULL AND b.state='ACCEPTED'
      AND b.requested_at>now()-interval '24 hours' AND l.external_session_id IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM vr_booking_launches x WHERE x.location_id=$1 AND x.external_session_id=l.external_session_id)
  ) UPDATE vr_booking_launches b SET external_session_id=c.external_session_id FROM candidates c
    WHERE b.nonce=c.nonce AND b.external_session_id IS NULL AND c.matches=1 AND c.requests=1`,[location]);
}
export async function bookingHistory(db,location,ref){
  return (await db.query(`SELECT b.nonce,b.game_name,b.mode,b.stations,b.minutes,b.requested_at,
    COALESCE(l.status,CASE WHEN b.state='PENDING' AND b.requested_at<now()-interval '30 seconds'
      THEN 'UNKNOWN' ELSE b.state END) AS status,l.duration_seconds,l.ended_at,l.raw_start->'groups' AS groups
    FROM vr_booking_launches b LEFT JOIN vr_session_logs l
      ON b.location_id=l.location_id AND b.external_session_id=l.external_session_id
    WHERE b.location_id=$1 AND b.booking_key=$2 AND b.state<>'REJECTED' ORDER BY b.requested_at DESC`,
    [location,bookingKey(ref)])).rows;
}
