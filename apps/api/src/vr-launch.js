import {createHash} from "node:crypto";

// VRP 4.7 uses the site's API for creation, with ordered player SIDs.
// Price and custom setting values are always reconstructed from the fresh catalog.
export const nativeCreate={native:true,fields:{mode:true,languages:true}};
const locale=code=>({zh_CN:"zh-Hans",zh_TW:"zh-Hant",hi_IN:"hi"}[code]??code.toLowerCase());
const priceIds={trial:"trial",paid:"license_ppm",included:"in_game"};
export function launchOptions(game,instances){
  if([96,982].includes(game.sid) || game.hidden || game.playtest_only || game.server_mode!==1 || !Number.isInteger(game.sid) ||
    !game.version || !Array.isArray(game.available_at) || !Array.isArray(game.prices) ||
    !Array.isArray(game.languages) || !Array.isArray(game.custom_params))return null;
  const prices={};
  for(const [mode,id] of Object.entries(priceIds)){
    const p=game.prices.find(p=>p.id===id && (!p.start_at||Date.parse(p.start_at)<Date.now()) &&
      (!p.stop_at||Date.parse(p.stop_at)>Date.now()));
    if(p)prices[mode]=p.value?.EN||id;
  }
  const languages=Object.fromEntries(game.languages.filter(l=>typeof l.code==="string"&&Number.isInteger(l.id))
    .map(l=>[locale(l.code),l.id]));
  const min=game.min_players,max=Math.min(game.is_singleplayer?1:8,game.max_players);
  if(!Number.isInteger(min)||min<1||!Number.isInteger(max)||min>max||
     !Object.keys(prices).length||!Object.keys(languages).length)return null;
  const stations=instances.filter(s=>game.available_at.includes(s.sid)&&!game.denied_at?.includes(s.sid)&&
    !game.errors_at?.includes(s.sid)&&!game.updating_at?.includes(s.sid)&&!s.session&&
    s.is_license_valid===true&&!s.is_license_empty&&!s.is_license_expired).map(s=>s.name);
  const params=game.custom_params;
  if(params.some(p=>p.type==="combobox"?!p.values?.[p.default-1]:
    p.type==="checkbox"?!["checked","unchecked"].includes(p.default):
    p.type!=="trackbar"||!Number.isFinite(p.default)))return null;
  const timer=params.findIndex(p=>p.type==="combobox"&&/^\[\$(TIMEQUEST|SESSIONTIME|SESSIONTIMEOVERRIDE|TOTALSESSIONTIME)\]$/.test(p.name));
  let times=[game.session_time/60];
  if(timer>=0){
    const values=params[timer].values.map(v=>Number(v.value));
    times=values.map(v=>v/(Math.max(...values)>180?60:1));
  }
  if(!times.length||times.some(m=>!Number.isInteger(m)||m<1||m>180))return null;
  const revision=createHash("sha256").update(JSON.stringify([game.sid,game.version,prices,languages,params,times,min,max])).digest("hex");
  return {prices,languages,min,max,times,stations,revision};
}

export function createQuery(cmd,board,selected){
  const game=board.launchGames?.find(g=>String(g.sid)===cmd.game);
  const options=board.catalog.find(g=>g.id===cmd.game)?.launch;
  if(!game||!options||cmd.revision!==options.revision||!Object.hasOwn(options.prices,cmd.mode)||
    !options.times.includes(cmd.minutes)||selected.length<options.min||selected.length>options.max||
    selected.some(s=>!options.stations.includes(s.name)))throw Error("CHANGED");
  const language=options.languages[cmd.language];
  const overrides=[];
  for(const station of selected){
    const code=options.languages[cmd.languages[station.name]];
    if(!language||!code)throw Error("INVALID");
    if(code!==language)overrides.push(station.id+"-"+code);
  }
  const params=game.custom_params.map(p=>{
    if(p.type==="checkbox")return p.default==="checked"?1:0;
    if(p.type==="combobox"&&/^\[\$(TIMEQUEST|SESSIONTIME|SESSIONTIMEOVERRIDE|TOTALSESSIONTIME)\]$/.test(p.name))
      return options.times.indexOf(cmd.minutes)+1;
    return p.default;
  });
  const q=new URLSearchParams({gsid:game.sid,gver:game.version,tr:cmd.mode==="trial"?1:0,
    tp:priceIds[cmd.mode],sl:language});
  if(game.tutorial_id)q.set("te",game.force_enable_tutorial||[44,115].includes(game.sid)?"1":"0");
  q.set("pt","0");
  q.set("cp",params.join(","));
  q.set("ms",selected.map(s=>s.id).join(","));
  q.set("tpc",String(selected.length));
  if(overrides.length)q.set("mls",overrides.join(","));
  return {native:true,path:"/session/create?"+q};
}

export async function launchGame(plan,headers,deviceUrl,request=fetch){
  const response=await request(new URL(plan.path,deviceUrl),{headers,method:"GET",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(10000)});
  if([401,403].includes(response.status))throw Error("LOGIN");
  if(!response.ok)throw Error("UNKNOWN");
  const result=await response.json();
  if(result?.success===false)throw Error("REJECTED");
  if(result?.success!==true||result.response===false)throw Error("UNKNOWN");
  return result;
}
