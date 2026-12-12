import {sheetLaunches} from "./vr-booking-sheets.js";

const base="/vr/sankt-poelten";
export function missingRows(stored,launches){
  if(!stored)return launches;
  const ids=new Set(stored.launchIds??[]);
  // Older batches only carried nonce markers on the extra rows.
  if(!stored.launchIds){
    for(const row of stored.extraRows??[])ids.add(row.sessionId.slice(3));
    const first=launches.find(g=>!ids.has(g.nonce)&&g.game_name===stored.payload.game&&g.start_time===stored.payload.startTime);
    if(first)ids.add(first.nonce);
    else if(stored.extraRows!=null)throw Error("AMBIGUOUS_LEGACY_BATCH");
  }
  return launches.filter(g=>!ids.has(g.nonce));
}

export function appendRows(stored,launches){
  const missing=missingRows(stored,launches);
  const extra=missing.map(g=>{
    const p=stored.payload;
    return {...p,game:g.game_name,startTime:g.start_time,players:g.stations.length||p.players,
      durationMinutes:g.duration_seconds==null?g.minutes:Math.round(g.duration_seconds/60),
      sessionId:"vr-"+g.nonce,bookingId:"vr-"+g.nonce+"-"+p.bookingId,
      total:0,price:0,onlineAmount:0,discountAmount:0,promoCode:"",discountReason:""};
  });
  return {...stored,launchIds:launches.map(g=>g.nonce),extraRows:[...(stored.extraRows||[]),...extra]};
}

export async function sampleStations(redis,location,stations){
  const key="vr-samples:"+location;
  if(!await redis.set(key+":tick","1","EX",60,"NX"))return;
  const sample=stations.map(({name,battery,error,session,online})=>({name,battery,error,busy:!!session,online}));
  await redis.multi().lpush(key,JSON.stringify({at:Date.now(),sample})).ltrim(key,0,10079).expire(key,604800).exec();
}

export function hardwareStats(samples){
  const stats=new Map();
  for(const {at,sample} of samples){
    for(const s of sample){
      const item=stats.get(s.name)??{name:s.name,errors:0,drop:0,minutes:0,busy:0,seen:0};
      const gap=(at-item.at)/60000;
      if(s.error&&(gap>3||item.error!==s.error))item.errors++;
      if(s.online){item.seen++;if(s.busy)item.busy++;}
      if(gap>0&&gap<=3&&s.busy&&item.playing&&s.battery>0&&item.battery>=s.battery&&item.battery-s.battery<=10){
        item.drop+=item.battery-s.battery;item.minutes+=gap;
      }
      stats.set(s.name,{...item,at,error:s.error,battery:s.battery,playing:s.busy});
    }
  }
  return [...stats.values()].map(s=>({name:s.name,errors:s.errors,usage:s.seen?Math.round(s.busy*100/s.seen):null,
    drain:s.minutes>=10?Math.round(60*s.drop/s.minutes):null}));
}

export function registerOperations(app,{db,redis,auth,permit,vrBoardAccess,vrPoeltenLocation,fetchTimeToGrowBookings,classifyTimeToGrowProduct,deviceUrl,syncStoredSessionToGoogleSheets,audit}){
  const access=[auth,permit("local_sites:open")];
  const bookings=[...access,permit("bookings:read")];
  let banners=new Map(),until=0,pending;
  async function covers(headers){
    if(Date.now()<until)return banners;
    if(!pending)pending=(async()=>{
      const get=async path=>{
        const r=await fetch(new URL("/webadmin/v1/"+path,deviceUrl),{headers,redirect:"error",signal:AbortSignal.timeout(6000)});
        if(!r.ok)throw Error("MEDIA");
        const v=await r.json();return v.response??v;
      };
      const [media,games]=await Promise.all([get("schema/filter/games?f=Name,In-app%20banners"),get("games")]);
      const map=new Map();
      for(const row of media){
        const game=games.find(g=>g.id===row.game_id);
        const files=row.schema?.["In-app banners"]?.flatMap(b=>b.File?.EN??[])??[];
        const valid=files.filter(f=>/^\d+\.(jpg|png|webp)$/.test(f.path));
        const image=valid.find(f=>f.width<f.height)??valid[0];
        if(game&&image)map.set(String(game.sid),image.path);
      }
      banners=map;until=Date.now()+3600000;
      return map;
    })().finally(()=>pending=null);
    return pending;
  }
  app.get(base+"/cover/:game",...access,vrBoardAccess,async(req,res)=>{
    try{
      const {headers}=req.vrBoard;
      const path=(await covers(headers)).get(req.params.game);
      if(!path)return res.sendStatus(404);
      const r=await fetch(new URL("/content/"+path,deviceUrl),{headers,redirect:"error",signal:AbortSignal.timeout(6000)});
      const type={jpg:"image/jpeg",png:"image/png",webp:"image/webp"}[path.split(".").pop()];
      if(!r.ok||!/^image\/(jpeg|png|webp)$/.test(type))return res.sendStatus(404);
      res.set("Cache-Control","private,max-age=3600").type(type).send(Buffer.from(await r.arrayBuffer()));
    }catch{res.sendStatus(502)}
  });

  app.get(base+"/stats",...access,async(req,res)=>{
    const site=await vrPoeltenLocation(req);
    if(!site)return res.sendStatus(403);
    const games=(await db.query(`SELECT l.game_name,count(*)::int plays,round(avg(l.duration_seconds)/60)::int minutes,
      count(*) FILTER(WHERE coalesce(b.mode,l.raw_start->>'mode')='paid')::int paid,
      count(*) FILTER(WHERE coalesce(b.mode,l.raw_start->>'mode')='trial')::int trial
      FROM vr_session_logs l LEFT JOIN vr_booking_launches b USING(location_id,external_session_id)
      WHERE l.location_id=$1 AND l.started_at>=now()-interval '7 days' GROUP BY l.game_name ORDER BY plays DESC`,[site.id])).rows;
    const samples=(await redis.lrange("vr-samples:"+site.id,0,-1)).map(s=>JSON.parse(s)).reverse().filter(s=>Date.now()-s.at<604800000);
    res.json({games,stations:hardwareStats(samples),samples:samples.length});
  });
  app.get(base+"/shift",...bookings,async(req,res)=>{
    const site=await vrPoeltenLocation(req);
    if(!site?.external_id)return res.sendStatus(403);
    const clubId=site.external_id;
    const date=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Vienna"}).format(new Date());
    const rows=(await db.query(`SELECT b.booking_key,b.nonce,b.game_name,b.requested_at,
      to_char(b.requested_at AT TIME ZONE 'Europe/Vienna','YYYY-MM-DD') as day,l.status,
      s.id,s.sheet_sync_payload,s.sheet_sync_status
      FROM vr_booking_launches b LEFT JOIN vr_session_logs l USING(location_id,external_session_id)
      LEFT JOIN sessions s ON s.sheet_sync_payload->>'clubId'=$2 AND s.sheet_sync_payload->'payload'->>'bookingId'=split_part(b.booking_key,':',3)
        AND s.status='FINISHED' AND s.room_id IN (SELECT id FROM rooms WHERE location_id=$1)
      WHERE b.location_id=$1 AND b.state='ACCEPTED' AND b.booking_key LIKE 'ttg:'||$2||':%'
        AND b.requested_at>now()-interval '24 hours' ORDER BY b.requested_at`,[site.id,clubId])).rows;
    const tasks=[];
    for(const key of new Set(rows.map(r=>r.booking_key))){
      const group=rows.filter(r=>r.booking_key===key);
      if(group.some(r=>r.status!=="FINISHED"))continue;
      const first=group[0],stored=first.sheet_sync_payload;
      const count=group.filter(r=>!stored?.launchIds?.includes(r.nonce)).length;
      const missing=stored&&!stored.launchIds?Math.max(0,group.length-1-(stored.extraRows?.length||0)):count;
      if(missing||first.sheet_sync_status!=="SYNCED")tasks.push({booking:key.split(":")[2],date:first.day,clubId,
        name:first.game_name,count:missing,session:first.id,sync:first.sheet_sync_status});
    }
    let next=null,failed=false;
    try{
      const time=new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Vienna",hour:"2-digit",minute:"2-digit"}).format(new Date());
      const b=(await fetchTimeToGrowBookings(clubId,date)).filter(b=>b.externalId&&b.start.date===date&&b.start.time>=time&&b.productName&&
        classifyTimeToGrowProduct(b.productName).zoneName==="VR"&&!rows.some(r=>r.booking_key==="ttg:"+clubId+":"+b.externalId))
        .sort((a,b)=>a.start.time.localeCompare(b.start.time))[0];
      const minute=value=>Number(value.slice(0,2))*60+Number(value.slice(3,5));
      if(b)next={inMinutes:minute(b.start.time)-minute(time),booking:b.externalId,clubId,date,time:b.start.time.slice(0,5),players:b.size,name:b.productName};
    }catch{failed=true}
    res.set("Cache-Control","no-store").json({next,tasks,failed});
  });
  app.post(base+"/append/:id",...bookings,permit("sessions:create"),async(req,res)=>{
    const site=await vrPoeltenLocation(req);
    if(!site?.external_id)return res.sendStatus(403);
    const session=(await db.query(`SELECT s.sheet_sync_payload AS stored FROM sessions s JOIN rooms r ON r.id=s.room_id
      WHERE s.id::text=$1 AND r.location_id=$2 AND r.kind='VR' AND s.status='FINISHED' AND s.sheet_sync_status='SYNCED'`,[req.params.id,site.id])).rows[0];
    const stored=session?.stored;
    if(!stored||stored.clubId!==site.external_id)return res.sendStatus(409);
    const launches=await sheetLaunches(db,site,{clubId:stored.clubId,bookingId:stored.payload.bookingId});
    if(!launches.length||launches.some(l=>!l.ended_at)||stored.launchIds?.some(id=>!launches.some(l=>l.nonce===id)))return res.sendStatus(409);
    let next;
    try{next=appendRows(stored,launches);}
    catch{return res.status(409).json({error:"CHECK_ORIGINAL_BATCH"});}
    if(next.extraRows.length===(stored.extraRows?.length??0))return res.sendStatus(409);
    const changed=await db.query(`UPDATE sessions SET sheet_sync_payload=$2,sheet_sync_status='PENDING'
      WHERE id=$1 AND sheet_sync_payload=$3 AND sheet_sync_status='SYNCED' RETURNING id`,[req.params.id,next,stored]);
    if(!changed.rowCount)return res.sendStatus(409);
    await audit(req,"vr.append","session",req.params.id,null,{count:next.extraRows.length-(stored.extraRows?.length??0)});
    const result=await syncStoredSessionToGoogleSheets(req.params.id,1+(stored.extraRows?.length??0));
    res.status(result.ok?200:502).json({status:result.status});
  });
}
