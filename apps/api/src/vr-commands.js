import {sessionPlan} from "./vr-session-controls.js";
import {bookingRef} from "./vr-bookings.js";
import {createQuery} from "./vr-launch.js";
import http from "node:http";
import { z } from "zod";

const key=z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/);
const lang=z.enum(["de","en","ru","es","fr","it","zh-Hans","ja","zh-Hant","ar","hi","id","pt","tr","cs","bg","uk","pl","lv","sk","nl","hu","he","el","lt","az","da","fi","ko","nn","ro","sr","sl","sv","th","vi"]);
const wireValue=z.string().regex(/^[A-Za-z0-9_-]{1,32}$/);
const profile=z.object({
  codes:z.record(lang,wireValue).optional(),
  method:z.enum(["GET","POST"]),
  modes:z.object({paid:wireValue,trial:wireValue}).strict().optional(),
  fields:z.object({mode:key.optional(),languages:key.optional(),game:key.optional(),stations:key.optional(),session:key.optional(),language:key.optional(),seconds:key.optional()}).strict()
}).strict();
const required={
  create:["game","stations","language","seconds"],join:["session","stations"],
  changepaidtime:["session","seconds"],terminate:["session"]
};
// No write protocol is assumed. Enable each operation only after checking its contract.
export function profiles(raw){
  try{
    const entries=Object.entries(JSON.parse(raw||"{}"));
    return Object.fromEntries(entries.filter(([name,p])=>{
      if(!Object.hasOwn(required,name)||!profile.safeParse(p).success)return false;
      if(p.codes && ((!p.fields.languages&&!p.fields.language)||!Object.keys(p.codes).length ||
        new Set(Object.values(p.codes)).size!==Object.keys(p.codes).length))return false;
      const fields=[...required[name]];
      if(p.fields.mode || p.modes){
        if(name!=="create" || !p.fields.mode || !p.modes || p.modes.paid===p.modes.trial)return false;
        fields.push("mode");
      }
      if(p.fields.languages){
        if(!["create","join"].includes(name))return false;
        fields.push("languages");
      }
      return fields.every(k=>p.fields[k]) && Object.keys(p.fields).length===fields.length &&
        new Set(Object.values(p.fields)).size===fields.length;
    }));
  }catch{return {};}
}
const sid=z.string().min(1).max(128);

const station=z.string().regex(/^SP(0[6-9]|1[0-3])$/);
const input=z.object({
  booking:bookingRef.optional(),
  mode:z.enum(["paid","trial","included"]).optional(),
  revision:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  languages:z.record(station,lang).optional(),
  action:z.enum(["create","join","changepaidtime","terminate","leave","adjust","pause","resume"]),
  delta:z.number().int().min(-15).max(15).optional(),
  nonce:z.string().uuid(),confirmed:z.literal(true),
  session:sid.optional(),game:sid,language:lang.optional(),
  minutes:z.number().int().min(1).max(180).optional(),
  stations:z.array(station).max(8).default([]),
  members:z.array(z.string()).max(8).default([])
}).strict();
export function parseCommand(body,enabled){
  const cmd=input.safeParse(body);
  if(!cmd.success || !enabled[cmd.data.action])throw Error("INVALID");
  const {action,mode,languages,stations}=cmd.data;
  const config=enabled[action];
  if(Boolean(config.fields.mode)!==Boolean(mode) || Boolean(config.fields.languages)!==Boolean(languages))throw Error("INVALID");
  if(languages && (Object.keys(languages).length!==stations.length || stations.some(n=>!Object.hasOwn(languages,n))))throw Error("INVALID");
  if(config.native&&action!=="create"){
    const c=cmd.data;
    if(!c.session||c.booking||c.revision||c.minutes||c.language)throw Error("INVALID");
    return c;
  }
  if(cmd.data.delta!==undefined)throw Error("INVALID");
  if(config.native){
    if(!cmd.data.revision)throw Error("INVALID");
    return cmd.data;
  }
  if(cmd.data.booking||mode==="included")throw Error("INVALID");
  const codes=config.codes??{de:"de",en:"en",ru:"ru"};
  if([cmd.data.language,...Object.values(languages??{})].some(code=>code&&!Object.hasOwn(codes,code)))throw Error("INVALID");
  return cmd.data;
}
export function planCommand(cmd,board,enabled){
  const {action,stations,game,session,language,minutes}=cmd;
  const config=enabled[action];
  if(!config)throw Error("INVALID");
  if(config.native&&action!=="create")return sessionPlan(cmd,board);
  const selected=stations.map(name=>board.stations.find(s=>s.name===name));
  const needsStations=action==="create"||action==="join";
  if(needsStations!==Boolean(stations.length)||new Set(stations).size!==stations.length ||
    selected.some(s=>!s?.ip || s.online!==true || s.battery===0 || s.session || s.error || !/^[\w.-]+$/.test(s.id)))throw Error("CHANGED");
  if(board.active.some(s=>!s.members.length) || new Set(board.stations.filter(s=>s.ip).map(s=>s.ip)).size!==board.stations.filter(s=>s.ip).length)throw Error("CHANGED");
  let host;
  if(action==="create"){
    if(!language || !minutes || !board.catalog.some(g=>g.id===game) || session)throw Error("INVALID");
    if(config.native)return createQuery(cmd,board,selected);
    host=selected[0].ip;
  }else{
    const current=board.active.find(s=>s.id===session);
    if(!session || !current?.host || board.active.filter(s=>s.id===session).length!==1 || current.gameId!==game || current.members.slice().sort().join()!==cmd.members.slice().sort().join())throw Error("CHANGED");
    if(action==="changepaidtime" && !minutes)throw Error("INVALID");
    host=current.host;
  }
  const encodeLang=code=>config.codes?.[code]??code;
  const values={game,session,language:encodeLang(language),seconds:minutes*60,stations:selected.map(s=>s.id).join(",")};
  const query=new URLSearchParams();
  for(const name of required[action])query.set(config.fields[name],String(values[name]));
  if(config.fields.mode)query.set(config.fields.mode,config.modes[cmd.mode]);
  // Pair the language codes with the ordered station SID list, never object key order.
  if(config.fields.languages)query.set(config.fields.languages,stations.map(n=>encodeLang(cmd.languages[n])).join(","));
  return {host,method:config.method,path:"/session/"+action+"?"+query};
}
export function dispatch(plan,headers,agent){
  return new Promise((resolve,reject)=>{
    const req=http.request({hostname:plan.host,port:6101,path:plan.path,method:plan.method,
      headers,agent,signal:AbortSignal.timeout(6000)},res=>{
      let body="";
      res.on("error",reject);
      res.on("data",chunk=>{body+=chunk;if(body.length>200000)res.destroy(Error("LIMIT"));});
      res.on("end",()=>{
        try{
          const data=JSON.parse(body);
          if(res.statusCode!==200 || !data || (plan.stage&&data.success!==true) || data.error || data.success===false || data.response===false)throw Error("UNKNOWN");
          resolve();
        }catch{reject(Error("UNKNOWN"));}
      });
    });
    req.on("error",reject);
    req.end();
  });
}
