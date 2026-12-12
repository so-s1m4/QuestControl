import {bookingKey} from "./vr-bookings.js";

export async function sheetLaunches(db,location,input){
  const key=bookingKey({source:"ttg",clubId:input.clubId,id:input.bookingId});
  return (await db.query(`SELECT b.nonce,b.game_name,COALESCE((
      SELECT ARRAY(SELECT jsonb_array_elements_text(g->'stations')) FROM jsonb_array_elements(l.raw_start->'groups') g
      WHERE jsonb_array_length(g->'stations')>cardinality(b.stations)
      ORDER BY jsonb_array_length(g->'stations') DESC LIMIT 1
    ),b.stations) AS stations,b.minutes,l.duration_seconds,l.ended_at,COALESCE(l.started_at,b.requested_at) AS started_at,
      to_char(COALESCE(l.started_at,b.requested_at) AT TIME ZONE $3,'HH24:MI') AS start_time
    FROM vr_booking_launches b LEFT JOIN vr_session_logs l
      ON l.location_id=b.location_id AND l.external_session_id=b.external_session_id
    WHERE b.location_id=$1 AND b.booking_key=$2 AND b.state='ACCEPTED'
    ORDER BY COALESCE(l.started_at,b.requested_at),b.requested_at,b.nonce`,
    [location.id,key,location.timezone||"Europe/Vienna"])).rows;
}

// Each headset represents one player on its first launch, capped at the
// recorded attendance so moving the team to spare PCs cannot bill them again.
function splitAmount(amount,weights){
  const count=weights.reduce((sum,n)=>sum+n,0);
  const cents=Math.round(Number(amount||0)*100);
  const shares=weights.map(n=>Math.floor(cents*n/count));
  const order=weights.map((n,i)=>({i,remainder:cents*n%count}))
    .sort((a,b)=>b.remainder-a.remainder);
  const left=cents-shares.reduce((sum,n)=>sum+n,0);
  for(let i=0;i<left;i++)shares[order[i].i]++;
  return shares.map(n=>n/100);
}

export function sheetRecord(clubId,payload,launches){
  if(!launches.length)return {clubId,payload};
  const seen=new Set();
  const weights=launches.map(game=>{
    const before=seen.size;
    for(const name of game.stations)if(seen.size<payload.players)seen.add(name);
    return seen.size-before;
  });
  if(!seen.size)weights[0]=1;
  const totals=splitAmount(payload.total,weights);
  const online=splitAmount(payload.onlineAmount,weights);
  const discounts=splitAmount(payload.discountAmount,weights);
  const rows=launches.map((game,i)=>({
    ...payload,game:game.game_name,startTime:game.start_time,
    players:game.stations.length||payload.players,
    durationMinutes:game.duration_seconds==null?game.minutes:Math.round(game.duration_seconds/60),
    // Code.gs searches for a substring of either marker. Prefix both extra
    // IDs so even a rollback by the original booking ID finds only row one.
    ...(i?{sessionId:"vr-"+game.nonce,bookingId:"vr-"+game.nonce+"-"+payload.bookingId}:{}),
    total:totals[i],onlineAmount:online[i],discountAmount:discounts[i],
    ...(!weights[i]?{price:0,discountReason:"",promoCode:""}:{})
  }));
  return {clubId,launchIds:launches.map(g=>g.nonce),payload:rows[0],extraRows:rows.slice(1)};
}

export async function sendSheetRecord(stored,send,rollback=false){
  const rows=[stored.payload,...(stored.extraRows||[])];
  if(rollback)rows.reverse();
  let first;
  for(const row of rows){
    let result;
    try{
      result=await send(stored.clubId,rollback?{...row,type:"session.rolled_back"}:row);
    }catch(error){
      // A partially synced batch may have never reached the later rows.
      if(rollback && row!==stored.payload && error.message?.endsWith(":SESSION_ROW_NOT_FOUND"))continue;
      throw error;
    }
    if(!result.configured||!result.ok){
      if(rollback)throw Error("GOOGLE_SHEETS_ROLLBACK_FAILED");
      return result;
    }
    if(rollback && [result.removed,result.deleted,result.found].includes(false))
      throw Object.assign(Error("GOOGLE_SHEETS_ROW_NOT_FOUND"),{code:"GOOGLE_SHEETS_ROW_NOT_FOUND"});
    if(row===stored.payload)first=result;
  }
  return {...first,rowCount:rows.length};
}
