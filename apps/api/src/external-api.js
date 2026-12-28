import {createHash,randomBytes,randomUUID} from "node:crypto";
import express from "express";
import {rateLimit} from "express-rate-limit";
import {z} from "zod/v4";
import {cameraStreams} from "./external-camera-streams.js";
import {lanRoutes,lanSettings} from "./external-lan.js";
import {collections} from "./external-resources.js";
import {ApiError,liveRoutes} from "./external-live.js";

const labels={
  "sites:read":"Локации, комнаты и игры","devices:read":"Устройства, интеграции и вызовы",
  "rooms:read":"Панели и подсказки","krampus:read":"Датчики и состояние Крампуса",
  "vr:read":"VR-станции и игры","cameras:read":"Список камер",
  "sessions:read":"Сессии","bookings:read":"Брони и Time to Grow",
  "inventory:read":"Склад и электроника","compliance:read":"Документы и проверки",
  "contacts:read":"Контакты клиентов","payments:read":"Оплата броней","staff:read":"Сотрудники, смены и часы",
  "lan:read":"Разрешённые сервисы Raspberry Pi","krampus:logs":"Журнал контроллера","cameras:frames":"Кадры камер","cameras:live":"WebRTC · видео и звук камер Home Assistant","vr:screens":"Экраны VR-станций",
  "cameras:control":"Позиции камер Tuya","rooms:control":"Команды комнат","krampus:control":"Механизмы и звуки Крампуса",
  "krampus:power":"Питание Крампуса","vr:control":"VR-игры, включая платный запуск","vr:desktop":"Рабочий стол с управлением"
};
const sensitive=new Set(["lan:read","contacts:read","payments:read","staff:read","krampus:logs","cameras:frames","cameras:live","vr:screens"]);
const scopes=Object.entries(labels).map(([id,label])=>({id,label,
  group:sensitive.has(id)?"Чувствительные данные":id.endsWith(":read")?"Чтение":"Управление"}));
const uuid=z.string().uuid();
const input=z.strictObject({name:z.string().trim().min(1).max(80),days:z.union([z.int().min(1).max(365),z.literal("never")]),
  scopes:z.array(z.enum(Object.keys(labels))).min(1).max(scopes.length),
  locationIds:z.array(uuid).min(1).max(100)});
const summary="id,name,scopes,location_ids,created_at,expires_at,last_used_at,revoked_at";
const owner="u.is_active AND u.deleted_at IS NULL AND r.name='OWNER'";
const active=`FROM external_api_keys k JOIN users u ON u.id=k.created_by JOIN roles r ON r.id=u.role_id
  WHERE ${owner} AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at>now())`;
const digest=token=>createHash("sha256").update(token).digest("hex");
const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);
function init(req,res,next){
  req.requestId=randomUUID();
  res.set({"x-request-id":req.requestId,"cache-control":"private, no-store"});
  next();
}
function fail(req,res,status,error){
  return res.status(status).json({error,requestId:req.requestId});
}
function handleError(e,req,res,_next){
  if(e instanceof ApiError)return fail(req,res,e.status,e.message);
  if(e instanceof z.ZodError)return res.status(400).json({error:"INVALID_INPUT",fields:e.issues.map(i=>i.path.join(".")),requestId:req.requestId});
  if(e.type==="entity.too.large")return fail(req,res,413,"TOO_LARGE");
  if(e.status>=400&&e.status<500)return fail(req,res,400,"INVALID_INPUT");
  console.error("External API",req.requestId,e.code||e.name);
  return fail(req,res,500,"INTERNAL_ERROR");
}
const limit=(count,keyGenerator)=>rateLimit({windowMs:60000,limit:count,standardHeaders:true,legacyHeaders:false,
  ...(keyGenerator?{keyGenerator}:{}),handler:(req,res)=>fail(req,res,429,"RATE_LIMIT")});

export async function desktopAllowed(db,grant){
  const result=await db.query(`SELECT 1 ${active} AND k.id=$1 AND $2=ANY(k.location_ids) AND 'vr:desktop'=ANY(k.scopes)`,
    [grant.keyId,grant.locationId]);
  return result.rows.length>0;
}

const jsonSchema=schema=>{
  const {$schema,...definition}=z.toJSONSchema(schema,{io:"input",override:({jsonSchema})=>{
    if(["uuid","date","date-time"].includes(jsonSchema.format))delete jsonSchema.pattern;
  }});
  return definition;
};
const content=schema=>({"application/json":{schema}});
const intro=`Используйте HTTPS и заголовок Authorization: Bearer <ключ>. Базовый путь /api/external/v1. GET /me возвращает права, UUID локаций и expires_at. Значение null означает бессрочный ключ. Владелец может отозвать его в любой момент. GET /openapi.json доступен с тем же ключом. Для списков используйте limit (1–200, обычно 50), затем offset равный nextOffset до null. Даты и время передавайте в ISO 8601 с часовым поясом. Фильтр locationId ограничивает выборку одной разрешённой локацией.
Для каждого POST передайте Content-Type: application/json, новый UUID в Idempotency-Key и confirmed: true в теле. Повтор UUID в течение часа отклоняется. После тайм-аута проверьте состояние устройства до новой команды. Подтверждение приёма команды не гарантирует завершение движения механизма.
На ключ доступно 120 запросов и до 20 команд в минуту. При 429 дождитесь Retry-After. Для получения событий бронирования и сессий владелец может настроить отдельный подписанный Webhook в «Интеграциях». Ошибки содержат error и requestId. Секрет показывается при выпуске один раз. Для замены выпустите новый ключ, переключите клиент и отзовите старый.`;
function specification(routes,granted){
  const paths={};
  for(const route of routes){
    if(route.scope&&!granted.includes(route.scope))continue;
    const path=route.path.replace(/:(\w+)/g,"{$1}");
    const parameters=Object.entries(route.params||{}).map(([name,schema])=>({name,in:"path",required:true,schema:jsonSchema(schema)}));
    if(route.query){
      const q=jsonSchema(route.query);
      for(const [name,schema] of Object.entries(q.properties))parameters.push({name,in:"query",schema,required:!!q.required?.includes(name)});
    }
    const responses={[route.status||200]:{description:route.status===202?"Принято":"Успешно",content:content(jsonSchema(route.output))}};
    for(const [code,description] of Object.entries({400:"Проверьте параметры",401:"Ключ недействителен",403:"Недостаточно прав",
      404:"Объект недоступен",409:"Конфликт, повтор команды или нужна настройка",422:"Команда отклонена",429:"Превышен лимит",500:"Ошибка сервера",502:"Нет ответа устройства или поставщика"})){
      responses[code]={description,content:content({$ref:"#/components/schemas/Error"})};
    }
    const op={operationId:(route.body?"post":"get")+path.replace(/[^a-zA-Z0-9]+(.)?/g,(_,letter)=>letter?.toUpperCase()||""),summary:route.summary,description:route.description||"",parameters,responses,
      tags:[labels[route.scope]||"Подключение"],"x-scope":route.scope||null};
    if(route.body){
      parameters.push({name:"Idempotency-Key",in:"header",required:true,schema:jsonSchema(uuid)});
      const schema=jsonSchema(route.body);
      for(const item of schema.anyOf||[schema]){
        item.properties.confirmed={type:"boolean",const:true};
        item.required=[...(item.required||[]),"confirmed"];
      }
      op.requestBody={required:true,content:{"application/json":{schema,example:{confirmed:true,...route.example}}}};
    }
    (paths[path]??={})[route.body?"post":"get"]=op;
  }
  return {openapi:"3.1.0",info:{title:"QuestControl API",version:"1.0.0",description:intro},
    servers:[{url:"/api/external/v1"}],security:[{integrationKey:[]}],
    components:{securitySchemes:{integrationKey:{type:"http",scheme:"bearer"}},
      schemas:{Error:{type:"object",properties:{error:{type:"string"},requestId:{type:"string",format:"uuid"},fields:{type:"array",items:{type:"string"}}},required:["error","requestId"]}}},paths};
}

export function registerExternalApi({api,settings,auth,audit,...services}){
  const {db,redis}=services;
  const cameras=cameraStreams(services,active);
  const routes=[
    {path:"/me",summary:"Мой ключ, разрешения и локации",output:z.object({id:uuid,name:z.string(),scopes:z.array(z.string()),location_ids:z.array(uuid),expires_at:z.iso.datetime().nullable().describe("Дата истечения или null для бессрочного ключа")}),run:({key})=>key},
    {path:"/openapi.json",summary:"Документация для этого ключа",output:z.looseObject({}),run:({key})=>specification(routes,key.scopes)},
    ...cameras.routes,...collections(db),...liveRoutes(services),...lanRoutes(services)
  ];
  const fullSpec=specification(routes,Object.keys(labels));
  settings.use(init,auth,wrap(async(req,res,next)=>{
    if(req.user.role!=="OWNER"||!(await db.query(`SELECT 1 FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=$1 AND ${owner}`,[req.user.sub])).rows.length)
      return fail(req,res,403,"OWNER_REQUIRED");
    next();
  }));
  settings.get("/",wrap(async(_req,res)=>{
    const keys=(await db.query(`SELECT ${summary} FROM external_api_keys ORDER BY created_at DESC`)).rows;
    const locations=(await db.query("SELECT id,name FROM locations ORDER BY name")).rows;
    res.json({keys,locations,scopes});
  }));
  settings.get("/openapi.json",(_req,res)=>res.json(fullSpec));
  settings.post("/",limit(10,req=>req.user.sub),wrap(async(req,res)=>{
    const data=input.parse(req.body);
    const locations=[...new Set(data.locationIds)],grants=[...new Set(data.scopes)];
    if((await db.query("SELECT id FROM locations WHERE id=ANY($1::uuid[])",[locations])).rows.length!==locations.length)
      return fail(req,res,400,"INVALID_LOCATION");
    const id=randomUUID(),token="qc_live_"+randomBytes(32).toString("base64url");
    await audit(req,"external.key.issue","external_api_key",id,null,{name:data.name,locations,grants,days:data.days});
    const {rows}=await db.query(`INSERT INTO external_api_keys(id,name,token_hash,scopes,location_ids,created_by,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,now()+$7::int*interval '1 day') RETURNING ${summary}`,
      [id,data.name,digest(token),grants,locations,req.user.sub,data.days==="never"?null:data.days]);
    res.status(201).json({key:rows[0],token});
  }));
  cameras.settings(settings,{audit,wrap,limit});
  lanSettings(settings,{db,audit,wrap});
  settings.delete("/:id",wrap(async(req,res)=>{
    const id=uuid.parse(req.params.id);
    const result=await db.query("UPDATE external_api_keys SET revoked_at=now() WHERE id=$1 AND revoked_at IS NULL RETURNING id",[id]);
    if(!result.rows.length)return fail(req,res,404,"KEY_NOT_FOUND");
    await audit(req,"external.key.revoke","external_api_key",id,null,null);
    res.status(204).end();
  }));
  settings.get("/activity",wrap(async(_req,res)=>{
    res.json((await db.query(`SELECT action,entity_id,request_id,created_at,after_state FROM audit_logs
      WHERE entity_type='external_api_key' ORDER BY id DESC LIMIT 100`)).rows);
  }));
  settings.use(handleError);

  api.use(init,limit(600),wrap(async(req,res,next)=>{
    const token=/^Bearer (qc_live_[\w-]{43})$/i.exec(req.get("authorization")||"")?.[1];
    if(!token)return fail(req,res,401,"INVALID_KEY");
    const {rows:[key]}=await db.query(`SELECT k.id,k.name,k.scopes,k.location_ids,k.expires_at,k.created_by,k.last_used_at
      ${active} AND k.token_hash=$1`,[digest(token)]);
    if(!key)return fail(req,res,401,"INVALID_KEY");
    req.apiKey=key;
    next();
  }),limit(120,req=>req.apiKey.id),express.json({limit:"32kb"}));
  const commandLimit=limit(20,req=>req.apiKey.id);
  for(const route of routes){
    const method=route.body?"post":"get";
    api[method](route.path,...(route.body?[commandLimit]:[]),wrap(async(req,res)=>{
      const key=req.apiKey;
      if(route.scope&&!key.scopes.includes(route.scope))return fail(req,res,403,"SCOPE_REQUIRED");
      const query=(route.query||z.strictObject({})).parse(req.query);
      if(query.locationId&&!key.location_ids.includes(query.locationId))return fail(req,res,403,"LOCATION_FORBIDDEN");
      if(query.from&&query.to&&Date.parse(query.from)>=Date.parse(query.to))return fail(req,res,400,"INVALID_RANGE");
      const params=z.strictObject(route.params||{}).parse(req.params);
      if(params.roomId)params.roomId=params.roomId.toLowerCase();
      let body,nonce;
      if(route.body){
        nonce=uuid.parse(req.get("Idempotency-Key")).toLowerCase();
        const {confirmed,...data}=req.body||{};
        if(confirmed!==true)return fail(req,res,400,"CONFIRMATION_REQUIRED");
        body=route.body.parse(data);
        if(!await redis.set("external-once:"+key.id+":"+nonce,"1","EX",3600,"NX"))return fail(req,res,409,"DUPLICATE");
      }
      if(!key.last_used_at||Date.now()-Date.parse(key.last_used_at)>60000)
        await db.query("UPDATE external_api_keys SET last_used_at=now() WHERE id=$1",[key.id]);
      if(route.body||sensitive.has(route.scope)){
        const details={route:route.path,params,nonce,action:body?.action||body?.command||body?.controlId||body?.sound||body?.preset,station:body?.station};
        await audit(req,"external.request","external_api_key",key.id,null,details);
        res.once("finish",()=>audit(req,"external.response","external_api_key",key.id,null,{route:route.path,status:res.statusCode})
          .catch(()=>console.error("External audit failed",req.requestId)));
      }
      const result=await route.run({key,params,query,body,nonce,req});
      // Normalize pg dates and enforce the documented output allowlist before serialization.
      const checked=route.output.safeParse(JSON.parse(JSON.stringify(result)));
      if(!checked.success)throw new ApiError(502,"INVALID_RESPONSE");
      res.status(route.status||200).json(checked.data);
    }));
  }
  api.use((req,res)=>fail(req,res,404,"NOT_FOUND"));
  api.use(handleError);
}
