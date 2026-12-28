import {z} from "zod/v4";
import {krampusRoomId} from "./krampus-power.js";
import {ApiError} from "./external-live.js";

// The agent independently enforces LOCAL_ORIGINS. Only the owner can register
// a target. API clients supply a UUID, never a destination, headers or query.
function localTarget(value){
  if(!/^(?:https?:\/\/192\.168\.31\.\d{1,3}(?::[1-9]\d{0,4})?)?\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*$/.test(value))return false;
  try{
    const url=new URL(value,"http://127.0.0.1");
    return (value.startsWith("/")?url.pathname===value:url.href===value&&
      /^192\.168\.31\./.test(url.hostname)&&Number(url.hostname.split(".")[3])>=1&&
      Number(url.hostname.split(".")[3])<=254);
  }catch{return false;}
}
const target=z.string().trim().min(1).max(512).refine(localTarget);
const service=z.strictObject({name:z.string().trim().min(1).max(80),target});
const uuid=z.string().uuid();
const summary=z.object({id:uuid,name:z.string(),location_id:uuid,room_id:uuid});
const from=`FROM external_lan_services s JOIN rooms r ON r.id=s.room_id
  WHERE s.room_id=$1 AND r.location_id=ANY($2::uuid[])`;

export function lanSettings(settings,{db,audit,wrap}){
  settings.get("/lan",wrap(async(_req,res)=>{
    const rows=await db.query("SELECT id,name,target FROM external_lan_services WHERE room_id=$1 ORDER BY name",[krampusRoomId]);
    res.json(rows.rows);
  }));
  settings.post("/lan",wrap(async(req,res)=>{
    const data=service.parse(req.body);
    const id=crypto.randomUUID();
    await audit(req,"external.lan.add","lan_service",id,null,{name:data.name});
    const result=await db.query(`INSERT INTO external_lan_services(id,room_id,name,target)
      SELECT $1,id,$3,$4 FROM rooms WHERE id=$2 ON CONFLICT DO NOTHING RETURNING id,name,target`,
      [id,krampusRoomId,data.name,data.target]);
    if(!result.rows.length)throw new ApiError(409,"ALREADY_REGISTERED_OR_ROOM_MISSING");
    res.status(201).json(result.rows[0]);
  }));
  settings.delete("/lan/:id",wrap(async(req,res)=>{
    const id=uuid.parse(req.params.id);
    const rows=await db.query("DELETE FROM external_lan_services WHERE id=$1 AND room_id=$2 RETURNING name",[id,krampusRoomId]);
    if(!rows.rows.length)throw new ApiError(404,"SERVICE_NOT_FOUND");
    await audit(req,"external.lan.remove","lan_service",id,rows.rows[0],null);
    res.status(204).end();
  }));
}

export function lanRoutes({db,roomAgentRequest}){
  return [
    {path:"/lan/services",scope:"lan:read",summary:"Разрешённые сервисы в сети Raspberry Pi",
      description:"Санкт-Пёльтен. Владелец публикует отдельные GET-ресурсы в разделе «Локальная сеть».",
      output:z.object({items:z.array(summary)}),
      async run({key}){
        const result=await db.query(`SELECT s.id,s.name,s.room_id,r.location_id ${from} ORDER BY s.name,s.id`,
          [krampusRoomId,key.location_ids]);
        return {items:result.rows};
      }},
    {path:"/lan/services/:serviceId",params:{serviceId:uuid},scope:"lan:read",summary:"Прочитать ресурс через Raspberry Pi",
      description:"Используйте UUID из GET /lan/services. Возвращает данные JSON или текст в поле data. HTML передаётся строкой. Переходы по ссылкам, cookies и заголовки клиента не передаются. Для интерактивного доступа используйте VPN.",
      output:z.object({id:uuid,contentType:z.string(),data:z.unknown()}),
      async run({key,params}){
        const {rows:[row]}=await db.query(`SELECT s.id,s.target ${from} AND s.id=$3`,
          [krampusRoomId,key.location_ids,params.serviceId]);
        if(!row||!target.safeParse(row.target).success)throw new ApiError(404,"SERVICE_NOT_FOUND");
        const reply=await roomAgentRequest(krampusRoomId,"proxy",{siteId:row.id,path:row.target});
        if(!reply?.success||!(reply.status>=200&&reply.status<300))throw new ApiError(502,"LAN_SERVICE_UNAVAILABLE");
        const contentType=String(reply.headers?.["content-type"]||"").split(";")[0].trim().toLowerCase();
        if(!["application/json","text/plain","text/html"].includes(contentType))throw new ApiError(502,"LAN_FORMAT_UNSUPPORTED");
        if(typeof reply.body!=="string"||reply.body.length>900000)throw new ApiError(502,"LAN_RESPONSE_TOO_LARGE");
        const body=Buffer.from(reply.body,"base64").toString("utf8");
        try{return {id:row.id,contentType,data:contentType==="application/json"?JSON.parse(body):body};}
        catch{throw new ApiError(502,"LAN_INVALID_JSON");}
      }}
  ];
}
