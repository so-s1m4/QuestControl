import {sessionIdOf} from "./vr-bookings.js";

const timerKey=(location,id)=>"vr-clock:"+location+":"+id;
const pendingKey=(location,game,stations)=>"vr-start:"+JSON.stringify([location,String(game),[...stations].sort()]);
const lifetime=86400;

// A create response may only acknowledge the launch. Match that case once,
// by exact game and station set, during the short startup window.
export async function rememberLaunch(redis,location,cmd,result){
  const id=sessionIdOf(result);
  if(id)await redis.setex(timerKey(location,id),lifetime,String(cmd.minutes*60));
  else await redis.setex(pendingKey(location,cmd.game,cmd.stations),45,String(cmd.minutes*60));
}

export async function timedGames(db,redis,location,games){
  if(!games.length)return [];
  const saved=await redis.mget(...games.map(g=>timerKey(location,g.id)));
  const missing=games.filter((g,i)=>saved[i]==null&&g.remaining==null).map(g=>g.id);
  const booked=new Map();
  if(missing.length){
    const {rows}=await db.query(`SELECT external_session_id,minutes FROM vr_booking_launches
      WHERE location_id=$1 AND state='ACCEPTED' AND external_session_id=ANY($2::text[])`,[location,missing]);
    for(const row of rows)booked.set(row.external_session_id,row.minutes*60);
  }
  return Promise.all(games.map(async(g,i)=>{
    const reported=g.remaining==null||g.duration==null?null:g.duration+g.remaining;
    let total=saved[i]==null?reported??booked.get(g.id):Number(saved[i]);
    if(total==null&&g.id&&g.gameId&&g.members.length&&g.duration!=null&&g.duration<=45){
      const key=pendingKey(location,g.gameId,g.members);
      const pending=await redis.get(key);
      if(pending){
        await redis.set(timerKey(location,g.id),pending,"EX",lifetime,"NX");
        await redis.del(key);
        total=Number(pending);
      }
    }
    if(!Number.isFinite(total)||g.duration==null)return g;
    return {...g,total,remaining:Math.max(0,total-g.duration)};
  }));
}

// Only called after ARVI accepts the change. Adding time after expiry gives
// the group the full extension, without subtracting overtime.
export async function rememberAdjustment(db,redis,location,cmd,active){
  const game=active.find(g=>g.id===cmd.session);
  if(!game)return;
  const [current]=await timedGames(db,redis,location,[game]);
  const total=cmd.action==="changepaidtime"?cmd.minutes*60:
    current.remaining==null?null:current.duration+Math.max(0,current.remaining+cmd.delta*60);
  if(total!=null)await redis.setex(timerKey(location,game.id),lifetime,String(total));
}
