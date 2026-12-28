import {randomBytes} from "node:crypto";

export function targetFor(stations,name){
  if(typeof name!=="string"||!/^SP(0[6-9]|1[0-3])$/.test(name))return null;
  const station=stations.find(s=>s.name===name);
  if(!station?.ip||station.online!==true||stations.filter(s=>s.ip===station.ip).length!==1)return null;
  return station.ip;
}

// One-use browser protocol, not a URL parameter or reusable panel cookie.
export async function desktopTicket(redis,host,userId,locationId,keyId){
  const token="qc."+randomBytes(32).toString("base64url");
  await redis.setex("vr-desktop:"+token,20,JSON.stringify({host,userId,locationId,keyId}));
  return token;
}

export async function desktopHost(req,url,redis,privateHost,authorizeKey){
  if(req.headers.origin!=="https://"+req.headers.host)return null;
  const token=req.headers["sec-websocket-protocol"]||"";
  if(token.startsWith("qc.")){
    if(!/^qc\.[\w-]{43}$/.test(token))return null;
    const raw=await redis.getdel("vr-desktop:"+token);
    if(!raw)return null;
    const grant=JSON.parse(raw);
    if(grant.keyId && !(await authorizeKey?.(grant)))return null;
    return privateHost(grant.host);
  }
  const id=String(req.headers.cookie||"").split(/;\s*/).find(v=>v.startsWith("quest_vr_poelten="))?.split("=")[1];
  const host=privateHost(url.searchParams.get("stationHost"));
  if(!id||!host)return null;
  const raw=await redis.get("vr-session:"+id);
  if(!raw||!JSON.parse(raw).desktop)return null;
  return (await redis.hvals("vr-catalog:station-ips")).includes(host)?host:null;
}

// Use the same signed-in ARVI station action the operator can click.
// Never copy the vendor's VNC credentials to the QuestControl app.
export function withDesktopAction(source){
  // ARVI 4.7: pF renders a station even in compact mode, where the VNC
  // button isn't mounted. Inside the button "r" is a prop, not React.
  const card="Y=fF(S),J=S>=cu.dense;return a.a.createElement(HB.a,";
  const hook=`Y=fF(S),J=S>=cu.dense,qcOpenDesktop=Ag().openDialog;
    Object(r.useEffect)(function(){
      var target=window.questDesktopTarget;
      if(!target || C.isMobile || !Yl(w) || w.ip!==target.ip ||
        (w.name||w.hostname)!==target.name)return;
      delete window.questDesktopTarget;
      window.questDesktopViewer=true;
      qcOpenDesktop(rH(w));
    },[C.isMobile,w,qcOpenDesktop]);
    return a.a.createElement(HB.a,`;
  // Keep the vendor viewer options inside ARVI. A fragment stays out of
  // proxy logs. Replace the panel in-place instead of nesting a LAN iframe.
  const viewer='p(li("dist/noVNC/vnc.html",{queryParams:o}))';
  const launch=`(function(){
    var direct=window.questDesktopViewer===true;
    var params=new URLSearchParams(o);
    params.set("host",location.hostname);
    params.set("port",location.port||"443");
    params.set("encrypt","1");
    params.set("autoconnect","1");
    params.set("resize","scale");
    params.set("reconnect","0");
    params.set("path","api/vr/sankt-poelten/vnc?stationHost="+encodeURIComponent(e.data.ip));
    var url="/api/vr/sankt-poelten/proxy/content/79/dist/noVNC/vnc.html#"+params.toString().replaceAll("+","%20");
    if(direct)location.replace(url);
    else p(url);
  })()`;
  return source.replace(card,hook).replace(viewer,launch);
}

export async function panelTicket(redis,host,station,userId,locationId){
  const ticket=randomBytes(32).toString("base64url");
  await redis.setex("vr-launch:"+ticket,60,JSON.stringify({
    userId,locationId,desktop:true,target:{ip:host,name:station}
  }));
  return ticket;
}
