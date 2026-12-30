import crypto from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { consentGranted, editVideos, guestVideos, playGuestVideo, prepareSelection,
  splitResult, videoFields, videoRequest } from "./krampus-video/highlights.js";
import { hintTotal, radioHint } from "./krampus-hints.js";
import { markTime } from "./krampus-video/media.js";
import { krampusRoomId } from "./krampus-power.js";

const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const publish = z.object({
  team:z.string().trim().min(1).max(48).regex(/^[^\p{Cc}\p{Cf}]+$/u),
  players:z.number().int().min(1).max(50),
  escaped:z.boolean(),
  hints:z.number().int().min(0).max(999),
  consent:z.literal(true),
  ...videoFields,
  photoConsent:z.boolean().optional(),
  photo:z.string().max(4_000_000).startsWith("data:image/jpeg;base64,").optional()
}).strict().refine(v=>!v.photo || v.photoConsent).refine(consentGranted);

const actions = {
  pulledRope:"Натянута верёвка медведя", activatedMask:"Активирована маска",
  triggeredTooth:"Сработал датчик зуба", reachedTileThreshold:"Достигнут порог пятнашек"
};

async function loadSession(db,id) {
  const {rows:[s]}=await db.query(`
    SELECT s.id,s.started_at,s.ended_at,s.remaining_seconds,
      ${hintTotal} AS hints,
      to_char(s.started_at AT TIME ZONE coalesce(l.timezone,'Europe/Vienna'),'YYYY-MM-DD') AS day,
      coalesce(s.manual_player_count,nullif((SELECT count(*)::int FROM session_participants WHERE session_id=s.id),0),b.players,0) AS players
    FROM sessions s JOIN rooms r ON r.id=s.room_id JOIN locations l ON l.id=r.location_id
    LEFT JOIN bookings b ON b.id=s.booking_id AND b.room_id=s.room_id
    WHERE s.id=$1 AND s.room_id=$2 AND s.status='FINISHED' AND s.ended_at>=s.started_at`,[id,krampusRoomId]);
  return s;
}

// Compare first recorded activations, not speculative puzzle completion times.
async function stageStats(db,s) {
  const {rows}=await db.query(`
    WITH recent AS (
      SELECT id,started_at,ended_at FROM sessions
      WHERE room_id=$1 AND status='FINISHED' AND started_at<$2 AND ended_at>started_at
        AND remaining_seconds IS NOT DISTINCT FROM $3
      ORDER BY started_at DESC LIMIT 100
    )
    SELECT action,count(*)::int AS samples,
      round(avg(extract(epoch FROM (a.observed_at-r.started_at))))::int AS average
    FROM recent r JOIN krampus_radio_action a ON a.session_id=r.id
    WHERE a.observed_at BETWEEN r.started_at AND r.ended_at
    GROUP BY action HAVING count(*)>=5`,[krampusRoomId,s.started_at,s.remaining_seconds]);
  return new Map(rows.map(({action,...stats})=>[action,stats]));
}

async function timeline(db,s,stats=new Map()) {
  const events=[];
  const seconds=date=>Math.max(0,Math.floor((+new Date(date)-s.started_at)/1000));
  const duration=seconds(s.ended_at);
  function add(date,kind,label,details={}) {
    if(!date || +new Date(date)<+s.started_at || +new Date(date)>+s.ended_at)return;
    events.push({at:seconds(date),videoSecond:markTime(date),kind,label,...details});
  }
  add(s.started_at,"game","Начало игры");
  const [steps,sensors,questions,answers,commands]=await Promise.all([
    db.query("SELECT action,observed_at FROM krampus_radio_action WHERE session_id=$1 ORDER BY observed_at,action",[s.id]),
    db.query(`SELECT measured_at,jsonb_object_agg(key,after_value) readings FROM krampus_sensor_event
      WHERE session_id=$1 GROUP BY measured_at ORDER BY measured_at`,[s.id]),
    db.query(`SELECT received_at,coalesce(nullif(corrected,''),original) AS question
      FROM krampus_radio_utterance WHERE session_id=$1 ORDER BY received_at`,[s.id]),
    db.query(`SELECT started_at,answer,status,guide_memory->>'repeatOf' AS repeat,(${radioHint}) AS hint
      FROM krampus_radio_draft WHERE session_id=$1 AND started_at IS NOT NULL ORDER BY started_at`,[s.id]),
    // Manual room commands were historically logged against the room, not a session.
    db.query(`SELECT a.created_at,action,after_state->>'command' command,after_state->>'sound' sound,
        after_state->'result'->>'success' AS ok
      FROM audit_logs a JOIN sessions s ON s.id=$1 WHERE a.created_at BETWEEN s.started_at AND s.ended_at AND
      ((entity_type='room' AND entity_id=$2 AND action IN ('krampus.command','krampus.sound'))
      OR (entity_type='session' AND entity_id=s.id::text AND action IN ('session.pause','session.resume','krampus.moment','krampus.hint.add','krampus.hint.subtract')))
      ORDER BY a.created_at,a.id`,[s.id,krampusRoomId])
  ]);
  let previous=0;
  for(const row of steps.rows) {
    if(!Object.hasOwn(actions,row.action)||row.observed_at<s.started_at||row.observed_at>s.ended_at)continue;
    const at=seconds(row.observed_at);
    add(row.observed_at,"stage",actions[row.action],{interval:at-previous,...stats.get(row.action)});
    previous=at;
  }
  for(const row of sensors.rows)add(row.measured_at,"sensor","Датчики",{readings:row.readings});
  for(const row of questions.rows)add(row.received_at,"question",row.question || "Вызов по рации");
  for(const row of answers.rows) {
    const confirmed=row.status==="finished";
    const kind=!confirmed?"interrupted":row.repeat?"repeat":row.hint?"hint":"reply";
    add(row.started_at,kind,row.answer);
  }
  for(const row of commands.rows) {
    if(row.action==="krampus.moment")add(row.created_at,"manual","Момент отмечен оператором");
    else if(row.action==="krampus.hint.add")add(row.created_at,"manualHint","Оператор дал подсказку · +1");
    else if(row.action==="krampus.hint.subtract")add(row.created_at,"hintCorrection","Поправка оператора · −1");
    else if(row.action.startsWith("session."))add(row.created_at,"game",row.action==="session.pause"?"Пауза":"Продолжение");
    else add(row.created_at,"command",(row.command||row.sound||"Остановка звука")+(row.ok==="false"?" · ошибка":""));
  }
  add(s.ended_at,"game","Конец игры");
  events.sort((a,b)=>a.at-b.at);
  return {day:s.day,duration,limit:s.remaining_seconds || null,players:s.players,
    hints:s.hints,events};
}

// Public data is built from a whitelist. No room IDs, radio text, mechanism
// names, employee actions or booking fields are copied to the guest record.
export function souvenir(replay,{team,players,escaped,hints}) {
  const {day,duration,limit,events}=replay;
  const milestones=events.filter(e=>e.kind==="stage").map(e=>e.at);
  const badges=[];
  if(escaped)badges.push("survivor");
  if(escaped && hints===0)badges.push("independent");
  if(escaped && limit===3600 && duration>0 && duration<3000)badges.push("fast");
  if(!escaped)badges.push("brave");
  return {team,players,escaped,hints,day,duration,limit,milestones,badges};
}

async function preparePhoto(data) {
  const bytes=Buffer.from(data.slice("data:image/jpeg;base64,".length),"base64");
  if(bytes[0]!==255 || bytes[1]!==216)throw new Error("JPEG required");
  // Decode and re-encode to discard EXIF (including GPS), embedded thumbnails and trailing data.
  return sharp(bytes,{limitInputPixels:16_000_000,failOn:"warning"}).rotate()
    .resize(1920,1920,{fit:"inside",withoutEnlargement:true}).jpeg({quality:86}).toBuffer();
}
const imageUrl=photo=>photo?"data:image/jpeg;base64,"+Buffer.from(photo).toString("base64"):null;
const wrap=fn=>(req,res,next)=>{
  res.set("Cache-Control","private, no-store");
  fn(req,res,next).catch(next);
};

export function registerKrampusReplay({app,db,auth,permit,allowedRoom,audit,encryptSetting,decryptSetting,recorder,cameraAllowed}) {
  const video={db,recorder,cameraAllowed};
  const allowCameras=permit("cameras:read");
  const checkVideoAccess=(req,res,next)=>req.body?.clips?.length?allowCameras(req,res,next):next();
  const base="/krampus/sessions/:id";
  const staff=[auth,permit("sessions:read"),wrap(async(req,res,next)=>{
    if(!["OWNER","ADMIN","OPERATOR"].includes(req.user.role) || !await allowedRoom(req,krampusRoomId))return res.sendStatus(403);
    const id=z.string().uuid().safeParse(req.params.id);
    const session=id.success && await loadSession(db,id.data);
    if(!session)return res.sendStatus(404);
    res.locals.game=session;
    next();
  })];

  app.get("/krampus/history",auth,permit("sessions:read"),wrap(async(req,res)=>{
    if(!["OWNER","ADMIN","OPERATOR"].includes(req.user.role) || !await allowedRoom(req,krampusRoomId))return res.sendStatus(403);
    const {rows}=await db.query(`SELECT s.id,s.started_at,
      to_char(b.starts_at AT TIME ZONE coalesce(l.timezone,'Europe/Vienna'),'HH24:MI') booking_time
      FROM sessions s JOIN rooms r ON r.id=s.room_id JOIN locations l ON l.id=r.location_id
      LEFT JOIN bookings b ON b.id=s.booking_id AND b.room_id=s.room_id
      WHERE s.room_id=$1 AND s.status='FINISHED' AND s.ended_at>=s.started_at ORDER BY s.started_at DESC LIMIT 50`,[krampusRoomId]);
    res.json(rows);
  }));

  app.get(base+"/replay",...staff,wrap(async(req,res)=>{
    const s=res.locals.game;
    const replay=await timeline(db,s,await stageStats(db,s));
    const {rows:[share]}=await db.query(`SELECT result,encrypted_token,expires_at FROM krampus_souvenirs
      WHERE session_id=$1 AND expires_at>now()`,[s.id]);
    res.json({...replay,videoWindow:[Math.ceil(+s.started_at/1000),Math.floor(+s.ended_at/1000)],
      share:share ? {...splitResult(share.result),
      token:decryptSetting(share.encrypted_token),expires:share.expires_at}:null});
  }));

  app.post(base+"/souvenir",...staff,permit("sessions:manage"),checkVideoAccess,wrap(async(req,res)=>{
    const parsed=publish.safeParse(req.body);
    if(!parsed.success)return res.status(400).json({error:"INVALID_RESULT"});
    const input=parsed.data,s=res.locals.game;
    let photo=null;
    if(input.photo) {
      try { photo=await preparePhoto(input.photo); }
      catch {return res.status(400).json({error:"INVALID_PHOTO"});}
    }
    const replay=await timeline(db,s);
    const result=souvenir(replay,input);
    if(input.clips.length){
      const selection=await prepareSelection(video,req,s,replay.events,input.clips);
      if(!selection)return res.status(409).json({error:"VIDEO_UNAVAILABLE"});
      result._videos=selection;
    }
    const token=crypto.randomBytes(32).toString("base64url");
    // Lock and recheck after processing the picture. Two operators cannot
    // accidentally invalidate each other's printed QR codes.
    const {rows:[saved]}=await db.query(`
      INSERT INTO krampus_souvenirs(session_id,token_hash,encrypted_token,result,photo)
      SELECT id,$2,$3,$4,$5 FROM sessions WHERE id=$1 AND room_id=$6 AND status='FINISHED'
        AND date_trunc('milliseconds',started_at)=$7 AND date_trunc('milliseconds',ended_at)=$8 FOR UPDATE
      ON CONFLICT(session_id) DO UPDATE SET token_hash=excluded.token_hash,encrypted_token=excluded.encrypted_token,
        result=excluded.result,photo=excluded.photo,published_at=now(),expires_at=excluded.expires_at
        WHERE krampus_souvenirs.expires_at<=now() RETURNING expires_at`,
      [s.id,digest(token),encryptSetting(token),result,photo,krampusRoomId,s.started_at,s.ended_at]);
    if(!saved)return res.status(409).json({error:"RELOAD_SESSION"});
    await audit(req,"krampus.souvenir.publish","session",s.id,null,{consent:true,photoConsent:Boolean(photo),videoConsent:!!input.clips.length,clips:input.clips,expires:saved.expires_at});
    res.status(201).json({token,expires:saved.expires_at,...splitResult(result)});
  }));

  app.patch(base+"/souvenir/videos",...staff,permit("sessions:manage"),checkVideoAccess,wrap(async(req,res)=>{
    const parsed=editVideos.safeParse(req.body);
    if(!parsed.success)return res.status(400).json({error:"INVALID_VIDEOS"});
    const {token,version,clips}=parsed.data,s=res.locals.game;
    const events=clips.length?(await timeline(db,s)).events:[];
    const selection=await prepareSelection(video,req,s,events,clips);
    if(!selection)return res.status(409).json({error:"VIDEO_UNAVAILABLE"});
    // An old browser tab must never restore a withdrawn selection.
    const {rows:[saved]}=await db.query(`UPDATE krampus_souvenirs
      SET result=jsonb_set(result,'{_videos}',$3::jsonb,true)
      WHERE session_id=$1 AND token_hash=$2 AND expires_at>now()
        AND (result->'_videos'->>'version') IS NOT DISTINCT FROM $4::text
      RETURNING expires_at`,[s.id,digest(token),selection,version]);
    if(!saved)return res.status(409).json({error:"RELOAD_SESSION"});
    await audit(req,"krampus.souvenir.videos","session",s.id,null,{videoConsent:!!clips.length,clips});
    res.json({version:selection.version,clips});
  }));

  app.delete(base+"/souvenir",...staff,permit("sessions:manage"),wrap(async(req,res)=>{
    const token=z.string().regex(/^[\w-]{43}$/).safeParse(req.body?.token);
    if(!token.success)return res.sendStatus(400);
    const removed=await db.query("DELETE FROM krampus_souvenirs WHERE session_id=$1 AND token_hash=$2 RETURNING session_id",
      [res.locals.game.id,digest(token.data)]);
    if(!removed.rows.length)return res.sendStatus(409);
    await audit(req,"krampus.souvenir.revoke","session",res.locals.game.id,null,null);
    res.sendStatus(204);
  }));

  // The token travels in the URL fragment and POST body, never in proxy logs.
  app.post("/guest/krampus",wrap(async(req,res)=>{
    const token=z.string().regex(/^[\w-]{43}$/).safeParse(req.body?.token);
    if(!token.success)return res.sendStatus(404);
    const {rows:[row]}=await db.query(`SELECT k.result,k.photo,k.expires_at,s.id,s.started_at,s.ended_at FROM krampus_souvenirs k
      JOIN sessions s ON s.id=k.session_id WHERE k.token_hash=$1 AND k.expires_at>now()
      AND s.room_id=$2 AND s.status='FINISHED'`,[digest(token.data),krampusRoomId]);
    if(!row)return res.sendStatus(404);
    const {result}=splitResult(row.result);
    let comparison=null;
    if(result.escaped && result.limit && result.duration>0) {
      const {rows:[stats]}=await db.query(`SELECT count(*)::int AS total,
        count(*) FILTER(WHERE (result->>'duration')::int>$1)::int AS slower
        FROM krampus_souvenirs WHERE expires_at>now() AND token_hash<>$2
        AND result->>'escaped'='true' AND (result->>'duration')::int>0 AND (result->>'limit')::int=$3`,
        [result.duration,digest(token.data),result.limit]);
      if(stats.total>=5)comparison={total:stats.total,percent:Math.round(stats.slower*100/stats.total)};
    }
    const videos=await guestVideos(video,row).catch(()=>[]);
    res.json({...result,comparison,expires:row.expires_at,photo:imageUrl(row.photo),videos});
  }));

  app.post("/guest/krampus/video",wrap(async(req,res)=>{
    const parsed=videoRequest.safeParse(req.body);
    if(!parsed.success)return res.sendStatus(404);
    const hash=digest(parsed.data.token);
    const {rows:[game]}=await db.query(`SELECT k.result,s.id,s.started_at,s.ended_at
      FROM krampus_souvenirs k JOIN sessions s ON s.id=k.session_id
      WHERE k.token_hash=$1 AND k.expires_at>now() AND s.room_id=$2 AND s.status='FINISHED'`,
      [hash,krampusRoomId]);
    if(!game)return res.sendStatus(404);
    await playGuestVideo(video,res,game,parsed.data.id,async version=>{
      const {rows}=await db.query(`SELECT 1 FROM krampus_souvenirs WHERE session_id=$1
        AND token_hash=$2 AND expires_at>now() AND result->'_videos'->>'version'=$3`,[game.id,hash,version]);
      return rows.length===1;
    });
  }));
  const prune=()=>db.query("DELETE FROM krampus_souvenirs WHERE expires_at<=now()")
    .catch(()=>console.error("Krampus souvenir cleanup failed"));
  setInterval(prune,3600000).unref();
}
