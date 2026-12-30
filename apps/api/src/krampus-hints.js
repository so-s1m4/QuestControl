import { randomUUID } from "node:crypto";
import { z } from "zod";
import { krampusRoomId } from "./krampus-power.js";

// Use the same rule for the timer, the event list and the team result.
export const radioHint = `status='finished' AND nullif(puzzle,'') IS NOT NULL
  AND nullif(guide_memory->>'repeatOf','') IS NULL`;

// The outer session is aliased as s. Count only events in this game, including
// corrections made by the operator. Never mutate the underlying radio log.
export const hintTotal = `greatest(0,
  (SELECT count(*) FROM krampus_radio_draft
    WHERE session_id=s.id AND started_at BETWEEN s.started_at AND coalesce(s.ended_at,now())
      AND ${radioHint})
  + coalesce((SELECT sum(CASE WHEN action='krampus.hint.add' THEN 1 ELSE -1 END)
    FROM audit_logs WHERE entity_type='session' AND entity_id=s.id::text
      AND action IN ('krampus.hint.add','krampus.hint.subtract')
      AND created_at BETWEEN s.started_at AND coalesce(s.ended_at,now())),0))::int`;

const change = z.object({
  delta:z.union([z.literal(1),z.literal(-1)]),
  expected:z.number().int().nonnegative(),
  requestId:z.string().uuid().optional()
}).strict();

async function adjust(db,id,actor,{delta,expected,requestId=randomUUID()}) {
  const client=await db.connect();
  try {
    await client.query("BEGIN");
    // Serialize taps from different devices with each other and with FINISH.
    const {rows:[game]}=await client.query(`SELECT status,ended_at FROM sessions
      WHERE id=$1 AND room_id=$2 AND started_at<=now() FOR UPDATE`,[id,krampusRoomId]);
    if(!game || game.status!=="RUNNING" || game.ended_at) {
      await client.query("ROLLBACK");
      return {error:"SESSION_NOT_RUNNING"};
    }
    const {rows:[{hints,previous}]}=await client.query(`SELECT ${hintTotal} AS hints,
      (SELECT created_at FROM audit_logs WHERE entity_type='session' AND entity_id=s.id::text
        AND created_at>=s.started_at AND request_id=$2 AND actor_user_id=$3
        AND action IN ('krampus.hint.add','krampus.hint.subtract') LIMIT 1) AS previous
      FROM sessions s WHERE s.id=$1`,[id,requestId,actor]);
    if(previous) {
      await client.query("COMMIT");
      return {hints,at:previous};
    }
    if(hints!==expected || hints+delta<0 || (delta>0 && hints>=999)) {
      await client.query("ROLLBACK");
      return {error:"HINT_COUNT_CHANGED",hints};
    }
    const action=delta===1?"krampus.hint.add":"krampus.hint.subtract";
    const {rows:[event]}=await client.query(`INSERT INTO audit_logs
      (actor_user_id,action,entity_type,entity_id,request_id,before_state,after_state)
      VALUES ($1,$2,'session',$3,$4,$5,$6) RETURNING created_at`,
      [actor,action,id,requestId,{hints},{hints:hints+delta}]);
    await client.query("COMMIT");
    return {hints:hints+delta,at:event.created_at};
  } catch(error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

export function registerKrampusHints({app,db,auth,permit,allowedRoom,recorder}) {
  app.post("/krampus/sessions/:id/hints",auth,permit("sessions:read"),permit("sessions:manage"),async(req,res,next)=>{
    try {
      res.set("Cache-Control","private, no-store");
      if(!["OWNER","ADMIN","OPERATOR"].includes(req.user.role) || !await allowedRoom(req,krampusRoomId))
        return res.sendStatus(403);
      const input=change.safeParse(req.body);
      if(!input.success || !z.string().uuid().safeParse(req.params.id).success)
        return res.status(400).json({error:"INVALID_HINT_CHANGE"});
      const id=req.params.id.toLowerCase();
      const result=await adjust(db,id,req.user.sub,input.data);
      if(result.error)return res.status(409).json(result);
      if(input.data.delta===1) {
        const state=recorder.status(id);
        result.cameras=state.enabled ? Number(state.door.online)+Number(state.table.online) : 0;
      }
      res.json(result);
    } catch(error) { next(error); }
  });
}
