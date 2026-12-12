import http from "node:http";

const id = row => String(row?.sid ?? row?.id ?? "");
const text = value => typeof value === "string" ? value.trim().slice(0,120) : "";
const seconds = value => Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
const array = value => {
  const payload = value?.response ?? value?.data ?? value;
  const rows = Array.isArray(payload) ? payload : payload?.items;
  if (!Array.isArray(rows) || rows.some(r => !r || typeof r !== "object")) throw Error("FORMAT");
  return rows;
};
function stationIp(value) {
  const match = /^192\.168\.31\.([1-9]\d{0,2})$/.exec(value);
  return match && +match[1] > 1 && +match[1] < 255 && +match[1] !== 131 ? match[0] : null;
}
export function normalizeBoard(instances, sessions, games, telemetry = []) {
  const catalog = array(games).map(g=>({id:id(g),name:text(g.name)||text(g.title)}))
    .filter(g=>g.id && g.name).sort((a,b)=>a.name.localeCompare(b.name));
  const stations = array(instances).map(row=>{
    const name = (text(row.name)||text(row.hostname)).toUpperCase();
    const info = telemetry.find(t=>t && (t.ip===row.ip && row.ip || t.station_sid!=null && String(t.station_sid)===id(row))) || {};
    const battery = info.hmd?.battery ?? info.headset?.battery ?? row.hmd?.battery ?? row.headset?.battery ?? row.battery;
    const online = row.is_online ?? row.online ?? info.online;
    const error = info.steamvr?.error ?? row.steamvr?.error ?? row.steamvr_error;
    return {name,id:id(row),ip:stationIp(row.ip),online:typeof online==="boolean"?online:null,
      battery:Number.isFinite(battery) && battery>=0 && battery<=100 ? Math.round(battery) : null,
      error:error && error!=="0" ? "SteamVR"+(Number.isInteger(error)?" · "+error:"") : null,
      session:null};
  }).filter(s=>/^SP(0[6-9]|1[0-3])$/.test(s.name)).sort((a,b)=>a.name.localeCompare(b.name));
  if(!stations.length || stations.some(s=>!s.id) ||
    new Set(stations.map(s=>s.id)).size!==stations.length ||
    new Set(stations.map(s=>s.name)).size!==stations.length) throw Error("FORMAT");
  const active = array(sessions).filter(s=>{
    if(s.is_terminated==null || s.is_terminated===false || s.is_terminated===0)return true;
    if(s.is_terminated===true || s.is_terminated===1)return false;
    throw Error("FORMAT");
  }).map(s=>{
    const game = text(s.game?.name)||text(s.game_name)||catalog.find(g=>g.id===String(s.game_sid??id(s.game)))?.name||"VR-сессия";
    const members = new Set();
    if (!Array.isArray(s.members)) throw Error("FORMAT");
    for (const member of s.members) {
      const row = member?.station ?? member?.instance ?? member;
      const key = typeof row==="object" ? String(row?.station_sid??row?.instance_sid??id(row)) : String(row);
      const station = stations.find(v=>v.id===key) ?? stations.find(v=>v.name===row?.name);
      if(!station || (row?.name && station.name!==row.name && /^SP\d+$/i.test(row.name))) throw Error("FORMAT");
      station.session=game;
      members.add(station.name);
    }
    const duration=seconds(s.duration), paid=seconds(s.paid_time);
    const host=stationIp(s.host_ip??s.host?.ip??s.ip);
    return {id:String(s.id??s.sid??""),gameId:String(s.game_sid??id(s.game)),host:stations.some(v=>v.ip===host)?host:null,game,members:[...members],duration,remaining:duration!==null && paid!==null ? Math.max(0,paid-duration):null};
  });
  return {stations,active,catalog};
}

// Short-lived, demand-driven frames. Never send a caller-provided address to the LAN.
export function frameReader(agent) {
  const cache=new Map();
  let active=0;
  return async ip=>{
    if (!stationIp(ip)) return null;
    const cached=cache.get(ip);
    if(cached && cached.until>Date.now()) return cached.promise;
    if(active>=2) return null;
    active++;
    const promise=new Promise(resolve=>{
      const request=http.get(`http://${ip}:1717/catcher/v1/get-screen?w=384&h=216`,
        {agent,signal:AbortSignal.timeout(1400)},response=>{
          const chunks=[];
          let size=0;
          response.on("error",()=>resolve(null));
          if(response.statusCode!==200){response.destroy();return resolve(null);}
          response.on("data",chunk=>{
            size+=chunk.length;
            if(size>180000){response.destroy();resolve(null);}
            else chunks.push(chunk);
          });
          response.on("end",()=>{
            const data=Buffer.concat(chunks);
            const mime=data[0]===255 && data[1]===216?"jpeg":data.subarray(0,8).toString("hex")==="89504e470d0a1a0a"?"png":null;
            resolve(mime?`data:image/${mime};base64,${data.toString("base64")}`:null);
          });
        });
      request.once("error",()=>resolve(null));
    }).finally(()=>{active--;});
    const entry={promise,until:Date.now()+5000};
    cache.set(ip,entry);
    setTimeout(()=>{if(cache.get(ip)===entry)cache.delete(ip);},5100).unref();
    return promise;
  };
}

export function createBoard({deviceUrl,agent,readFrame=frameReader(agent),get=fetch,telemetryEnabled=true}) {
  const catalogs=new WeakMap();
  return async (headers,previews,owner,internal=false)=>{
    async function read(path) {
      const response=await get(new URL("/webadmin/v1/"+path,deviceUrl),{
        headers,signal:AbortSignal.timeout(3500),redirect:"error"
      });
      if([401,403].includes(response.status)) throw Error("LOGIN");
      if(!response.ok) throw Error("OFFLINE");
      return response.json();
    }
    const cached=owner && catalogs.get(owner);
    const [instances,sessions,games]=await Promise.all([read("instances"),read("sessions"),
      cached && cached.until>Date.now()?cached.value:read("games")]);
    if(owner && cached?.value!==games) catalogs.set(owner,{value:games,until:Date.now()+120000});
    const rows=array(instances);
    const host=rows.find(r=>/^SP(0[6-9]|1[0-3])$/i.test(r.name||r.hostname) &&
      (r.is_online??r.online)!==false && stationIp(r.ip))?.ip;
    let telemetry=[];
    if(host && telemetryEnabled) {
      try {
        const result=await new Promise((resolve,reject)=>{
          http.get(`http://${host}:22031/discovery/telemetry`,{agent,signal:AbortSignal.timeout(1300)},res=>{
            let body="";
            res.on("error",reject);
            if(res.statusCode!==200){res.destroy();return reject(Error("OFFLINE"));}
            res.on("data",chunk=>{body+=chunk;if(body.length>500000)res.destroy(Error("LIMIT"));});
            res.on("end",()=>resolve(body));
          }).on("error",reject);
        });
        telemetry=array(JSON.parse(result));
      } catch { /* Missing telemetry is unknown, never a healthy reading. */ }
    }
    const board=normalizeBoard(instances,sessions,games,telemetry);
    if(board.active.some(s=>!s.members.length)){
      for(const station of board.stations)if(!station.session && station.online)station.online=null;
    }
    if(internal)return board;
    for(const session of board.active){session.manageable=!!session.host && !!session.id && !!session.gameId;delete session.host;}
    const queue=board.stations.filter(s=>previews && s.ip && s.online!==false);
    async function worker(){
      while(queue.length){
        const s=queue.shift();
        s.frame=await readFrame(s.ip);
      }
    }
    await Promise.all([worker(),worker()]);
    for(const s of board.stations){delete s.ip;delete s.id;}
    return board;
  };
}
