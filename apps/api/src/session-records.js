import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { recordSessionWorkTime } from "./session-work-time.js";
import { sendSheetRecord, sheetLaunches } from "./vr-booking-sheets.js";

const id = z.string().uuid();
const money = z.number().finite().min(0).max(999999.99).transform(value => Math.round(value * 100) / 100);
const count = z.number().int().min(0).max(1000);
const text = z.string().trim().max(200);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const localTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
  .refine(value => z.string().date().safeParse(value.slice(0,10)).success && time.safeParse(value.slice(11)).success);
const prices = {
  total: money, onlineAmount: money, price: money, discountAmount: money, discountReason: text, promoCode: text,
};
const line = z.object({
  game: text.min(1), startTime: time, durationMinutes: z.number().int().positive().max(1440),
  players: count, ...prices,
});
const source = z.object({
  clubId: z.string().regex(/^[a-z0-9]{26}$/), date: z.string().date(), bookingId: z.string().min(1).max(128),
  launchIds: z.array(z.string().max(128)).max(100),
});
export const recordSchema = z.object({
  revision: z.string().optional(), source: source.optional(), roomId: id, gameId: id.nullable(), game: text.min(1),
  startedAt: localTime, endedAt: localTime, players: count, ...prices, paymentStatus: text,
  customer: text, phone: text, administrator: text, comments: z.string().trim().max(2000),
  lines: z.array(line).max(100),
  deductions: z.array(z.object({itemId:id, quantity:count.refine(n => n>0)})).max(100),
  workTime: z.boolean(), sync: z.boolean(),
}).refine(v => v.startedAt < v.endedAt, {path:["endedAt"]})
  .refine(v => new Set(v.deductions.map(d=>d.itemId)).size === v.deductions.length, {path:["deductions"]});

function reject(code, status=409) {
  throw Object.assign(new Error(code), { recordError: code, status });
}

// Financial identifiers and booking references are never accepted from the editor.
export function makeSheetRecord(record, session, location, bookingId, previous, minutes, launchIds) {
  const {game, players, total, onlineAmount, price, discountAmount, discountReason, promoCode,
    administrator, phone, comments, paymentStatus, startedAt, lines} = record;
  const base = {
    type:"session.recorded", sessionId:session.id, bookingId, date:startedAt.slice(0,10),
    locationName:location.name, roomName:location.room_name, game, startTime:startedAt.slice(11),
    durationMinutes:minutes, players, total, onlineAmount, price, discountAmount, discountReason, promoCode,
    administrator, phone, comments, paymentStatus,
  };
  const rows = lines.length ? lines.map((row,i) => {
    if (!i) return {...base,...row};
    const key = previous?.extraRows?.[i-1]?.sessionId || "vr-"+(launchIds?.[i] || randomUUID());
    return {...base,...row,sessionId:key,bookingId:key+"-"+bookingId};
  }) : [base];
  return {clubId:location.external_id, payload:rows[0], extraRows:rows.slice(1), ...(launchIds && {launchIds})};
}

export async function changeStock(client, sessionId, locationId, userId, deductions) {
  const prior = (await client.query("SELECT item_id,quantity FROM session_inventory_deductions WHERE session_id=$1",[sessionId])).rows;
  const changes = new Map(prior.map(d=>[d.item_id,Number(d.quantity)]));
  for (const {itemId,quantity} of deductions) changes.set(itemId,(changes.get(itemId)||0)-quantity);
  for (const itemId of [...changes.keys()].sort()) {
    const delta = changes.get(itemId);
    if (!delta) continue;
    const item = (await client.query(`UPDATE inventory_items SET quantity=quantity+$1,updated_by=$2,updated_at=now()
      WHERE id=$3 AND location_id=$4 AND quantity+$1>=0 AND ($1>0 OR (is_active AND lower(category) LIKE '%магнит%'))
      RETURNING quantity`,[delta,userId,itemId,locationId])).rows[0];
    if (!item) reject("INSUFFICIENT_STOCK");
    await client.query(`INSERT INTO inventory_movements(item_id,delta,quantity_after,reason,created_by)
      VALUES($1,$2,$3,$4,$5)`,[itemId,delta,item.quantity,"Сессия "+sessionId,userId]);
    const next = deductions.find(d=>d.itemId===itemId);
    if (next) await client.query(`INSERT INTO session_inventory_deductions(session_id,item_id,quantity) VALUES($1,$2,$3)
      ON CONFLICT(session_id,item_id) DO UPDATE SET quantity=excluded.quantity`,[sessionId,itemId,next.quantity]);
    else await client.query("DELETE FROM session_inventory_deductions WHERE session_id=$1 AND item_id=$2",[sessionId,itemId]);
  }
}

// Caller holds the transaction. A historical record never issues a live room command.
export async function saveRecord(client, input, {userId, sessionId, allowed, importBooking}) {
  const site = (await client.query(`SELECT l.id,l.external_id,l.name,l.timezone,r.name room_name,
    $2::timestamp AT TIME ZONE coalesce(l.timezone,'Europe/Vienna') AS start,
    $3::timestamp AT TIME ZONE coalesce(l.timezone,'Europe/Vienna') AS finish
    FROM rooms r JOIN locations l ON l.id=r.location_id WHERE r.id=$1`,
    [input.roomId,input.startedAt,input.endedAt])).rows[0];
  if (!site || !await allowed(site.id)) reject("LOCATION_FORBIDDEN",403);
  const old = sessionId && (await client.query(`SELECT s.*,s.xmin::text revision,r.location_id,b.external_id external_booking
    FROM sessions s JOIN rooms r ON r.id=s.room_id LEFT JOIN bookings b ON b.id=s.booking_id
    WHERE s.id=$1 FOR UPDATE OF s`,[sessionId])).rows[0];
  if (sessionId && (!old || old.location_id!==site.id)) reject("SESSION_NOT_FOUND",404);
  if (old && (old.revision!==input.revision || old.status!=="FINISHED" || old.sheet_sync_status==="PENDING")) reject("SESSION_CHANGED");
  if (input.gameId) {
    const game = (await client.query("SELECT name FROM games WHERE id=$1 AND room_id=$2 AND (is_active OR id=$3)",
      [input.gameId,input.roomId,old?.game_id])).rows[0];
    if (!game) reject("GAME_NOT_IN_ZONE",400);
    input.game=game.name;
  }
  let bookingId=old?.booking_id, launches=old?.sheet_sync_payload?.launchIds;
  if (input.source) {
    if (sessionId || site.external_id!==input.source.clubId) reject("LOCATION_FORBIDDEN",403);
    const imported=await importBooking(site);
    bookingId=imported.booking.id;
    if ((await client.query("SELECT 1 FROM sessions WHERE booking_id=$1",[bookingId])).rows.length) reject("SESSION_ALREADY_RECORDED");
    launches=(await sheetLaunches(client,site,input.source)).map(row=>row.nonce);
    if (!isDeepStrictEqual(launches,input.source.launchIds)) reject("VR_LAUNCHES_CHANGED");
  }
  // Preserve sub-minute precision when just changing prices or the number of people.
  const start = old?.started_at && Math.floor(+old.started_at/60000)===+site.start/60000 ? old.started_at : site.start;
  const end = old?.ended_at && Math.floor(+old.ended_at/60000)===+site.finish/60000 ? old.ended_at : site.finish;
  if (!(end>start)) reject("INVALID_TIME",400);
  const values=[input.roomId,input.gameId,start,end,input.players];
  const session=(old ? await client.query(`UPDATE sessions SET room_id=$1,game_id=$2,started_at=$3,ended_at=$4,manual_player_count=$5
    WHERE id=$6 RETURNING id`,[...values,sessionId]) :
    await client.query(`INSERT INTO sessions(room_id,game_id,started_at,ended_at,manual_player_count,booking_id,status,remaining_seconds)
      VALUES($1,$2,$3,$4,$5,$6,'FINISHED',0) RETURNING id`,[...values,bookingId])).rows[0];
  if (!old && bookingId) await client.query(`INSERT INTO session_participants(session_id,person_id,participant_role,category_at_play,age_band_at_play)
    SELECT $1,person_id,participant_role,category_at_booking,age_band_at_booking FROM booking_participants WHERE booking_id=$2
    ON CONFLICT DO NOTHING`,[session.id,bookingId]);
  await changeStock(client,session.id,site.id,userId,input.deductions);
  if (input.workTime) await recordSessionWorkTime(client,session.id,userId);
  if (old) {
    // Don't overwrite manually adjusted staff hours or reassign a shift to the editor.
    await client.query(`UPDATE work_time_entries SET arrived_at=$2::timestamptz-interval '30 minutes',
      left_at=$3::timestamptz+interval '30 minutes',booking_snapshot=coalesce(booking_snapshot,'{}') ||
      jsonb_build_object('startsAt',$2::timestamptz,'productName',$4::text,'roomName',$5::text)
      WHERE session_id=$1 AND arrived_at=$6::timestamptz-interval '30 minutes' AND left_at=$7::timestamptz+interval '30 minutes'`,
      [session.id,start,end,input.game,site.room_name,old.started_at,old.ended_at]);
  }
  if (input.lines.length) {
    for (const field of ["total","onlineAmount","discountAmount"]) {
      input[field]=money.parse(input.lines.reduce((sum,row)=>sum+row[field],0));
    }
  }
  const previous=old?.sheet_sync_payload;
  const sheetId=previous?.payload?.bookingId || input.source?.bookingId || old?.external_booking || "manual-"+session.id;
  const sync=!!(previous?.payload || input.sync);
  if (sync && !site.external_id) reject("NO_SHEET",400);
  const stored=sync ? makeSheetRecord(input,session,site,sheetId,previous,Math.max(1,Math.round((end-start)/60000)),launches) : null;
  const changed=sync && (!previous || !isDeepStrictEqual(previous.payload,stored.payload) ||
    !isDeepStrictEqual(previous.extraRows||[],stored.extraRows));
  if (changed && previous) stored.previous=previous.previous || previous;
  const {deductions,source,revision,workTime,...details}=input;
  await client.query(`UPDATE sessions SET state=jsonb_set(state,'{record}',$2::jsonb),
    sheet_sync_payload=$3,sheet_sync_status=CASE WHEN $4 THEN 'PENDING' ELSE sheet_sync_status END WHERE id=$1`,
    [session.id,JSON.stringify({...details,sync}),changed ? stored : previous,changed]);
  return {id:session.id, before:old||null, changed, location:site.name};
}

export async function syncSessionReport(db,sessionId,sender,skip=0){
  // The connector deduplicates inserts by session ID. Serialize replacements with
  // edits and retries. Keep the old payload until its rollback is confirmed.
  const client=await db.connect();
  const send=(club,row)=>sender(club,row,client);
  let result, failure;
  try {
    await client.query("BEGIN");
    const stored=(await client.query("SELECT sheet_sync_payload FROM sessions WHERE id=$1 FOR UPDATE",[sessionId])).rows[0]?.sheet_sync_payload;
    if(!stored?.clubId||!stored?.payload)throw Object.assign(new Error("SHEET_SYNC_DATA_MISSING"),{code:"SHEET_SYNC_DATA_MISSING"});
    try {
      if(stored.previous){
        try { await sendSheetRecord(stored.previous,send,true); }
        catch(error) {
          if(!error.message?.endsWith(":SESSION_ROW_NOT_FOUND")) throw error;
        }
        delete stored.previous;
        await client.query("UPDATE sessions SET sheet_sync_payload=$2 WHERE id=$1",[sessionId,stored]);
      }
      const pending=[stored.payload,...(stored.extraRows||[])].slice(skip);
      result=await sendSheetRecord({clubId:stored.clubId,payload:pending[0],extraRows:pending.slice(1)},send);
    } catch(error) { failure=error; }
    const status=result?.configured&&result.ok?"SYNCED":"FAILED";
    const reason=failure ? String(failure.message||failure).slice(0,500) : result?.configured?"INVALID_RESPONSE":"NOT_CONFIGURED";
    await client.query(`UPDATE sessions SET sheet_sync_status=$2,sheet_sync_error=$3,
      sheet_synced_at=CASE WHEN $2='SYNCED' THEN now() ELSE sheet_synced_at END WHERE id=$1`,
      [sessionId,status,status==="SYNCED"?null:reason]);
    await client.query("COMMIT");
    result={...result,status};
  } catch(error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
  if(failure) throw failure;
  return result;
}

export function registerSessionRecords(app, {
  db, auth, permit, locationAllowed, fetchTimeToGrowBookings, importTimeToGrowBooking, audit,
  sendTelegramImportantLog, syncStoredSessionToGoogleSheets,
}) {
  const route = handler => (req,res,next) => handler(req,res).catch(next);
  const staff = (req,res,next) => ["OWNER","ADMIN","OPERATOR"].includes(req.user.role) ? next() : res.sendStatus(403);
  app.get("/session-records/options",auth,staff,permit("sessions:read"),route(async(req,res)=>{
    const {sessionId,clubId,locationId}=z.object({
      sessionId:id.optional(), clubId:source.shape.clubId.optional(), locationId:id.optional(),
    }).parse(req.query);
    const sites=(await db.query(`SELECT l.id,l.name,l.external_id,
      EXISTS(SELECT 1 FROM app_settings WHERE key='google_sheets:'||l.external_id) sheets,
      to_char(now() AT TIME ZONE coalesce(l.timezone,'Europe/Vienna'),'YYYY-MM-DD"T"HH24:MI') AS local_now
      FROM locations l WHERE ($1 OR l.id IN (SELECT location_id FROM user_locations WHERE user_id=$2))
      AND ($3::uuid IS NULL OR l.id=$3) AND ($4::text IS NULL OR l.external_id=$4)
      AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM sessions s JOIN rooms r ON r.id=s.room_id WHERE s.id=$5 AND r.location_id=l.id))
      ORDER BY l.name`,[req.user.role==="OWNER",req.user.sub,locationId,clubId,sessionId])).rows;
    if (!sites.length) return res.sendStatus(403);
    const ids=sites.map(site=>site.id);
    const [rooms,games,stock,operator]=await Promise.all([
      db.query("SELECT id,name,location_id FROM rooms WHERE location_id=ANY($1::uuid[]) ORDER BY name",[ids]),
      db.query(`SELECT g.id,g.name,g.room_id FROM games g JOIN rooms r ON r.id=g.room_id
        WHERE r.location_id=ANY($1::uuid[]) AND (g.is_active OR g.id=(SELECT game_id FROM sessions WHERE id=$2))
        ORDER BY g.name`,[ids,sessionId]),
      db.query(`SELECT i.id,i.location_id,i.name,i.game_id,i.quantity,0 AS deducted
        FROM inventory_items i LEFT JOIN session_inventory_deductions d ON d.item_id=i.id AND d.session_id=$2
        WHERE i.location_id=ANY($1::uuid[]) AND ((i.is_active AND lower(i.category) LIKE '%магнит%') OR d.quantity>0)
        ORDER BY i.quantity DESC,i.name`,[ids,sessionId]),
      db.query("SELECT display_name FROM users WHERE id=$1",[req.user.sub]),
    ]);
    const session=sessionId && (await db.query(`SELECT s.id,s.xmin::text revision,
      (SELECT jsonb_object_agg(d.item_id,d.quantity) FROM session_inventory_deductions d WHERE d.session_id=s.id) deductions,
      s.room_id,s.game_id,s.state->'record' record,
      s.status,s.sheet_sync_payload,s.sheet_sync_status,g.name game_name,b.customer_name,b.customer_phone,b.payment_status,b.amount_cents,
      coalesce(s.manual_player_count,(SELECT count(*)::int FROM session_participants WHERE session_id=s.id)) players,
      to_char(s.started_at AT TIME ZONE coalesce(l.timezone,'Europe/Vienna'),'YYYY-MM-DD"T"HH24:MI') AS start,
      to_char(s.ended_at AT TIME ZONE coalesce(l.timezone,'Europe/Vienna'),'YYYY-MM-DD"T"HH24:MI') AS finish,
      EXISTS(SELECT 1 FROM work_time_entries WHERE session_id=s.id) work_time
      FROM sessions s JOIN rooms r ON r.id=s.room_id JOIN locations l ON l.id=r.location_id
      LEFT JOIN bookings b ON b.id=s.booking_id LEFT JOIN games g ON g.id=s.game_id
      WHERE s.id=$1 AND l.id=ANY($2::uuid[])`,[sessionId,ids])).rows[0];
    if (sessionId && session?.status!=="FINISHED") return res.status(409).json({error:"SESSION_CHANGED"});
    if(session) for(const item of stock.rows) item.deducted=session.deductions?.[item.id]||0;
    res.set("Cache-Control","no-store").json({sites,rooms:rooms.rows,games:games.rows,stock:stock.rows,
      administrator:operator.rows[0].display_name,session});
  }));

  async function submit(req,res) {
    const sessionId=req.params.id && id.parse(req.params.id);
    const input=recordSchema.parse(req.body);
    let external;
    if (input.source) {
      const {clubId,date,bookingId}=input.source;
      const location=(await db.query("SELECT id FROM locations WHERE external_id=$1",[clubId])).rows[0];
      if (sessionId || !location || !await locationAllowed(req,location.id)) return res.sendStatus(403);
      external=(await fetchTimeToGrowBookings(clubId,date)).find(item=>item.externalId===bookingId);
      if (!external?.canImport) return res.status(422).json({error:"INCOMPLETE_EXTERNAL_BOOKING"});
    }
    const client=await db.connect();
    let result;
    try {
      await client.query("BEGIN");
      result=await saveRecord(client,input,{
        userId:req.user.sub, sessionId, allowed:site=>locationAllowed(req,site,client),
        importBooking:site=>importTimeToGrowBooking(client,site,external,false),
      });
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      if (error.recordError) return res.status(error.status).json({error:error.recordError});
      throw error;
    } finally { client.release(); }
    await audit(req,sessionId?"session.edit":"session.record","session",result.id,result.before,input);
    if (!sessionId) void sendTelegramImportantLog("sessionRecorded","Сессия записана",[
      ["Локация",result.location],["Игра",input.game],["Дата и время",input.startedAt.replace("T"," ")],["Игроков",input.players]]);
    let status=result.before?.sheet_sync_status||null;
    if (result.changed) {
      try { status=(await syncStoredSessionToGoogleSheets(result.id)).status; }
      catch (error) { console.error("Session sync failed",result.id,error); status="FAILED"; }
    }
    res.status(sessionId?200:201).json({id:result.id,date:input.startedAt.slice(0,10),sheetStatus:status});
  }
  app.post("/session-records",auth,staff,permit("sessions:create"),route(submit));
  app.put("/session-records/:id",auth,staff,permit("sessions:manage"),route(submit));
}
