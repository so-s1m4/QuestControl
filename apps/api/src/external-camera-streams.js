import {z} from "zod/v4";
import {ApiError} from "./external-live.js";

const scope="cameras:live";
const id=z.string().regex(/^camera\.[a-z0-9_]{1,180}$/);
const camera=z.object({id,name:z.string().min(1).max(320),available:z.boolean()});
const answer=z.object({type:z.literal("answer"),sdp:z.string().max(65536)});
const offer=z.strictObject({sdp:z.string().min(40).max(24000)});
const unavailable=()=>new ApiError(502,"CAMERA_MEDIA_UNAVAILABLE");
const endpoint="http://qc-camera-rtc:9081";
const json=async response=>{
  if(!response.ok)throw unavailable();
  return response.json();
};

// A private HTTP response stays open for the entire lifetime of the peer.
// A lost API process, expired key or failed authorization closes that lease.
export async function watch({request,headers,cameraId,sdp,allowed,interval=10000}){
  if(!/^v=0\r?\n/.test(sdp)||!/^m=audio /m.test(sdp)||!/^m=video /m.test(sdp)||
    (sdp.match(/^m=/gm)||[]).length!==2||(sdp.match(/^a=recvonly\r?$/gm)||[]).length!==2)
    throw new ApiError(400,"RECVONLY_AUDIO_VIDEO_REQUIRED");
  const controller=new AbortController();
  const stop=()=>controller.abort();
  let deadline=setTimeout(stop,40000),check;
  async function recheck(){
    const timeout=setTimeout(stop,5000);
    try{
      if(!await allowed())return stop();
      if(!controller.signal.aborted)check=setTimeout(recheck,interval);
    }catch{stop();}finally{clearTimeout(timeout);}
  }
  try{
    const response=await request(endpoint+"/watch",{method:"POST",headers,redirect:"error",signal:controller.signal,
      body:JSON.stringify({camera:cameraId,sdp})});
    if(!response.ok){
      await response.body?.cancel();
      if(response.status===400)throw new ApiError(400,"INVALID_WEBRTC_OFFER");
      if(response.status===404)throw new ApiError(404,"CAMERA_NOT_FOUND");
      if(response.status===409)throw new ApiError(409,"CAMERA_OFFLINE");
      if(response.status===429)throw new ApiError(429,"CAMERA_CAPACITY");
      throw unavailable();
    }
    const reader=response.body.getReader();
    let line="";
    while(!line.includes("\n")){
      const {done,value}=await reader.read();
      if(done)throw unavailable();
      line+=Buffer.from(value).toString();
      if(line.length>70000)throw unavailable();
    }
    const result=answer.parse(JSON.parse(line.split("\n",1)[0]));
    if(!await allowed())throw new ApiError(403,"SESSION_REVOKED");
    clearTimeout(deadline);
    check=setTimeout(recheck,interval);
    void (async()=>{
      try{
        while(!controller.signal.aborted){
          deadline=setTimeout(stop,16000);
          if((await reader.read()).done)break;
          clearTimeout(deadline);
        }
      }catch{/* A disconnect ends the lease. */}
      finally{clearTimeout(check);clearTimeout(deadline);stop();}
    })();
    return result;
  }catch(error){
    clearTimeout(deadline);stop();
    throw error instanceof ApiError?error:unavailable();
  }
}

export function cameraStreams({db,decryptSetting,mediaRequest=fetch},active){
  async function config(){
    const row=(await db.query("SELECT encrypted_value FROM app_settings WHERE key='ha_camera_streams'")).rows[0];
    if(!row||!decryptSetting)throw new ApiError(409,"CAMERA_BRIDGE_NOT_CONFIGURED");
    const {secret,locationId}=decryptSetting(row.encrypted_value);
    return {locationId,headers:{"content-type":"application/json",authorization:"Bearer "+secret}};
  }
  async function list({key,query={}}){
    const {locationId,headers}=await config();
    if((key&&!key.location_ids.includes(locationId))||(query.locationId&&query.locationId!==locationId))return {items:[]};
    try{
      const data=await json(await mediaRequest(endpoint+"/cameras",{headers,redirect:"error",signal:AbortSignal.timeout(6000)}));
      const items=z.array(camera).max(200).parse(data).map(item=>({...item,locationId}));
      return {items};
    }catch{throw unavailable();}
  }
  async function open({key,params,body,req}){
    const {locationId,headers}=await config();
    if(key&&!key.location_ids.includes(locationId))throw new ApiError(404,"CAMERA_NOT_FOUND");
    const allowed=async()=>{
      if(key)return (await db.query(`SELECT 1 ${active} AND k.id=$1 AND $2=ANY(k.location_ids) AND 'cameras:live'=ANY(k.scopes)`,
        [key.id,locationId])).rows.length>0;
      return req.user.exp*1000>Date.now()&&Boolean((await db.query(`SELECT 1 FROM users u JOIN roles r ON r.id=u.role_id
        WHERE u.id=$1 AND u.is_active AND u.deleted_at IS NULL AND r.name='OWNER'`,[req.user.sub])).rows.length);
    };
    return watch({request:mediaRequest,headers,cameraId:params.cameraId,sdp:body.sdp,allowed});
  }
  return {
    routes:[
      {path:"/camera-streams",scope,summary:"Камеры Home Assistant со звуком",
        description:"Только разрешённые камеры выбранных локаций. available отражает состояние Home Assistant. Запрос не включает видео.",
        query:z.strictObject({locationId:z.string().uuid().optional()}),
        output:z.object({items:z.array(camera.extend({locationId:z.string().uuid()}))}),run:list},
      {path:"/camera-streams/:cameraId/webrtc",scope,summary:"Открыть WebRTC с видео H.264 и звуком Opus",
        description:"Подставьте id из GET /camera-streams. Создайте RTCPeerConnection с video и audio в режиме recvonly. Передайте SDP из createOffer после setLocalDescription. Передайте ответ в setRemoteDescription. Для остановки вызовите close(). Ключ храните на сервере приложения. Отзыв ключа разрывает активные подключения.",
        params:{cameraId:id},body:offer,example:{sdp:"<SDP offer с video и audio recvonly>"},output:answer,run:open}
    ],
    settings(router,{audit,wrap,limit}){
      router.get("/camera-streams",wrap(async(_req,res)=>res.json(await list({}))));
      router.post("/camera-streams/:cameraId/webrtc",limit(20,req=>req.user.sub),wrap(async(req,res)=>{
        const params=z.strictObject({cameraId:id}).parse(req.params);
        const body=offer.parse(req.body);
        await audit(req,"camera.stream.open","home_assistant",null,null,{cameraId:params.cameraId,transport:"WEBRTC"});
        res.json(await open({params,body,req}));
      }));
    }
  };
}
