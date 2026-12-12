import {timedGames} from "./vr-timers.js";
// Keep station addresses, credentials and preview frames out of the global feed.
export async function cacheVrGames(redis,locationId,games,db) {
  const timed=await timedGames(db,redis,locationId,games);
  const active=timed.map(({id,gameId,game,members,remaining,duration,total})=>({
    id, gameId, name:game, members, remaining, total, elapsed:duration
  }));
  await redis.setex("vr-active:"+locationId,25,JSON.stringify({at:Date.now(),active}));
  return timed;
}

export function vrGames(snapshot,location,now) {
  if(!snapshot || now-snapshot.at>25000)return [];
  const age=Math.max(0,Math.floor((now-snapshot.at)/1000));
  return snapshot.active.map(({id,gameId,name,members,remaining,elapsed,total})=>({
    kind:"vr",id,gameId,name,members,locationId:location.id,location:location.name,
    total:total??(remaining==null||elapsed==null?null:remaining+elapsed),
    remaining:remaining==null?null:Math.max(0,remaining-age),
    elapsed:elapsed==null?null:elapsed+age
  }));
}

export function roomGame(row,krampusId,now) {
  const krampus=row.room_id===krampusId;
  const paused=row.status==="PAUSED";
  const elapsed=row.started_at&&!paused?Math.max(0,Math.floor((now-new Date(row.started_at))/1000)):0;
  const total=row.remaining_seconds??(krampus?3600:null);
  const game={
    kind:krampus?"krampus":"room",id:row.id,roomId:row.room_id,
    name:krampus?"Krampus House":row.game_name||row.room_name,room:row.room_name,
    locationId:row.location_id,location:row.location_name,paused,total,elapsed,
    remaining:total==null?null:Math.max(0,total-elapsed)
  };
  if(krampus){
    const slots=Array.from({length:5},(_,i)=>row.readings?.["table"+i]);
    if(now-new Date(row.measured_at)<15000 && slots.every(x=>x===1||x===0)){
      game.artifacts=slots.map(value=>value===0);
      game.count=game.artifacts.filter(Boolean).length;
    }
    if(row.action){
      game.action=row.action;
      game.age=Math.max(0,Math.floor((now-new Date(row.observed_at))/1000));
    }
  }
  return game;
}

export function activeSessions({db,redis,isOwner,hasPermission,vrPoeltenLocation,krampusRoomId}){
  return async(req,res)=>{
    res.set("cache-control","private, no-store");
    if(!["OWNER","ADMIN","OPERATOR"].includes(req.user.role))return res.json([]);
    const games=[];
    if(hasPermission(req.user,"sessions:read")){
      const owner=isOwner(req);
      const {rows}=await db.query(`
        SELECT s.id,s.room_id,s.status,s.started_at,s.remaining_seconds,
          r.name room_name,r.location_id,l.name location_name,g.name game_name,
          k.readings,k.measured_at,a.action,a.observed_at
        FROM sessions s JOIN rooms r ON r.id=s.room_id JOIN locations l ON l.id=r.location_id
        LEFT JOIN games g ON g.id=s.game_id
        LEFT JOIN krampus_sensor_state k ON k.session_id=s.id
        LEFT JOIN LATERAL (
          SELECT action, observed_at FROM krampus_radio_action WHERE session_id=s.id
          ORDER BY observed_at DESC LIMIT 1
        ) a ON true
        WHERE s.status IN ('RUNNING','PAUSED')
          AND ${owner?"TRUE":"r.location_id IN (SELECT location_id FROM user_locations WHERE user_id=$1)"}
        ORDER BY s.started_at,s.id`,owner?[]:[req.user.sub]);
      games.push(...rows.map(row=>roomGame(row,krampusRoomId,Date.now())));
    }
    if(hasPermission(req.user,"local_sites:open")){
      const site=await vrPoeltenLocation(req);
      if(site){
        const raw=await redis.get("vr-active:"+site.id).catch(()=>null);
        if(raw)games.push(...vrGames(JSON.parse(raw),site,Date.now()));
      }
    }
    res.json(games);
  };
}
