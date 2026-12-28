import {z} from "zod/v4";
import {krampusRoomId} from "./krampus-power.js";
import {tableItems,tableReading} from "./krampus-table.js";
import {targetFor,desktopTicket} from "./vr-desktop.js";
import {hardwareStats} from "./vr-operations.js";
import {timedGames} from "./vr-timers.js";

export class ApiError extends Error {
  constructor(status,code){super(code);this.status=status;}
}
const uuid=z.string().uuid(), station=z.string().regex(/^SP(0[6-9]|1[0-3])$/);
const scalar=z.union([z.number(),z.boolean(),z.string(),z.null()]);
const values=z.record(z.string(),scalar);
const accepted=z.object({accepted:z.literal(true)});
const room={roomId:uuid};
const strict=z.strictObject;
const powerOutput=z.object({plug:z.boolean().nullable(),usb:z.boolean().nullable()});
const sp="Санкт-Пёльтен. Требуется автовход ARVI. ";
const gameId=z.string().min(1).max(128);
const vrInput=z.union([
  strict({action:z.literal("create"),game:gameId,stations:z.array(station).min(1).max(8),
    revision:z.string().regex(/^[0-9a-f]{64}$/),mode:z.enum(["paid","trial","included"]),
    language:z.string().max(10),languages:z.record(station,z.string().max(10)),minutes:z.int().min(1).max(180)}),
  strict({action:z.enum(["join","leave","terminate","adjust","pause","resume"]),game:gameId,session:gameId,
    members:z.array(station).min(1).max(8),stations:z.array(station).max(1).optional(),delta:z.int().min(-15).max(15).optional()})
]);
const sensors=z.object({
  roomId:uuid,updatedAt:z.string().nullable(),stale:z.boolean(),values,
  artifacts:z.record(z.string(),z.boolean()).nullable()
});
const stationData=z.object({name:station,online:z.boolean().nullable(),battery:z.number().nullable(),
  error:z.string().nullable(),session:z.string().nullable()});
const activeGame=z.object({id:z.string(),gameId:z.string(),game:z.string(),members:z.array(station),
  duration:z.number().nullable(),remaining:z.number().nullable(),controls:z.object({leader:station,deltas:z.array(z.int()),removable:z.array(station),joinable:z.array(station),
    canRemove:z.boolean(),pause:z.boolean(),resume:z.boolean()}).nullish()});
const catalogItem=z.object({id:z.string(),name:z.string(),launch:z.object({
  prices:z.record(z.string(),z.union([z.string(),z.number()])),languages:z.record(z.string(),z.int()),min:z.int(),max:z.int(),
  times:z.array(z.int()),stations:z.array(z.string()),revision:z.string()
}).nullable()});
const offline=()=>new ApiError(502,"UPSTREAM_UNAVAILABLE");
const obj=z.looseObject({});
const roomActions=["status","start_game","pause_game","reset_room","send_hint","add_time","end_game"];

function powerState(state){
  if(!state||state.error)throw offline();
  return {plug:state.plug??null,usb:state.usb??null};
}
function sample(raw){
  const updatedAt=typeof raw?.updatedAt==="string"?raw.updatedAt:null;
  const age=Date.now()-Date.parse(updatedAt);
  const stale=raw?.stale!==false||raw?.ok===false||!raw?.values||!Number.isFinite(age)||age < -1000||age>4000;
  const bits=!stale&&tableReading({success:true,result:raw});
  return {roomId:krampusRoomId,updatedAt,stale,
    values:stale?{}:Object.fromEntries(Object.entries(raw.values).filter(([k,v])=>
      /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(k)&&["number","boolean"].includes(typeof v))),
    artifacts:bits?Object.fromEntries(tableItems.map((item,i)=>[item.card,bits[i]==="0"])):null};
}
// Expose only values explicitly referenced by controls, never the whole local /status.
function panelValues(manifest,state){
  const entries=[];
  for(const block of manifest.blocks)for(const category of block.categories)for(const control of category.controls){
    if(!control.statePath)continue;
    const value=control.statePath.split(".").reduce((o,k)=>o&&Object.hasOwn(o,k)?o[k]:undefined,state);
    entries.push([control.id,scalar.safeParse(value).success?value:null]);
  }
  return Object.fromEntries(entries);
}

export function liveRoutes({db,redis,roomAgentRequest,krampusCommands,power,controlManifest,vrPoeltenLocationRecord,
  arviLogin,vrBoard,vrCommand,fetchTimeToGrowBookings,cameraPresets,go2rtc,request=fetch}){
  async function checkRoom(key,id=krampusRoomId){
    const {rows}=await db.query("SELECT id FROM rooms WHERE id=$1 AND location_id=ANY($2::uuid[])",[id,key.location_ids]);
    if(!rows.length)throw new ApiError(404,"ROOM_NOT_FOUND");
  }
  async function agent(id,event,payload){
    const data=await roomAgentRequest(id,event,payload);
    if(!data?.success)throw new ApiError(data?.error==="AGENT_NOT_CONFIGURED"?409:502,
      ["AGENT_NOT_CONFIGURED","AGENT_TIMEOUT"].includes(data?.error)?data.error:"AGENT_FAILED");
    return data.result;
  }
  async function krampus(key,operation,extra={}){
    await checkRoom(key);
    return agent(krampusRoomId,"krampus",{operation,...extra});
  }
  async function vrSite(key){
    const location=await vrPoeltenLocationRecord();
    if(!location||!key.location_ids.includes(location.id))throw new ApiError(404,"VR_NOT_FOUND");
    return location;
  }
  async function boardAccess(key){
    const location=await vrSite(key);
    const login=await arviLogin.current().catch(()=>null);
    if(!login)throw new ApiError(409,"ARVI_LOGIN_REQUIRED");
    return {location,...login};
  }
  async function board(access,previews=false,internal=false){
    try{return await vrBoard(access.headers,previews,null,internal);}
    catch(error){
      if(error.message==="LOGIN")await arviLogin.expire(access.sessionId);
      throw offline();
    }
  }
  async function scopedCamera(key,id){
    const camera=(await db.query(`SELECT c.stream_key,c.provider FROM cameras c LEFT JOIN rooms r ON r.id=c.room_id
      WHERE c.id=$1 AND COALESCE(c.location_id,r.location_id)=ANY($2::uuid[]) AND c.archived_at IS NULL`,
      [id,key.location_ids])).rows[0];
    if(!camera)throw new ApiError(404,"CAMERA_NOT_FOUND");
    return camera;
  }
  async function manifest(id){
    const result=controlManifest.safeParse(await agent(id,"control-panel",{operation:"manifest"}));
    if(!result.success)throw offline();
    return result.data;
  }
  return [
    {path:"/krampus/sensors",scope:"krampus:read",summary:"Датчики Крампуса в реальном времени",output:sensors,
      description:`Опрос раз в 1–2 секунды. При stale=true значения скрыты. Пример свежего фрагмента — {"stale":false,"values":{"game":1,"table0":0}}. Порог свежести 4 секунды. game=1 означает игру. Для table0…4 ноль означает предмет на месте (кристалл, книга, кубок, нож, анкх). tableTop и tableBottom — концевики крышки, mask и bearItem — герконы, rope — верёвка, ir — ИК, mortar — ступа, start — кнопка. plate1…4Home/Move — позиция и движение дисков. puzzle15 ≤ 428 — порог пятнашек. bearHead > 200 — поднята, < 100 — опущена.`,
      run:async({key})=>sample(await krampus(key,"sensors"))},
    {path:"/krampus/status",scope:"krampus:read",summary:"Контроллер и состояние игры",
      output:z.object({serialEnabled:z.boolean().nullable(),game:z.string().nullable(),uptime:z.number().nullable()}),
      async run({key}){
        const s=await krampus(key,"status");
        return {serialEnabled:s?.serial?.enabled??null,game:s?.game?.state??null,uptime:s?.uptime??null};
      }},
    {path:"/krampus/logs",scope:"krampus:logs",summary:"Последние 150 строк последовательного порта",
      output:z.object({lines:z.array(z.object({at:z.union([z.string(),z.number()]).optional(),direction:z.string().optional(),line:z.string()}))}),
      async run({key}){return {lines:(await krampus(key,"logs")).lines.slice(-150)};}},
    {path:"/krampus/power",scope:"krampus:read",summary:"Состояние питания розетки и USB",output:powerOutput,
      async run({key}){await checkRoom(key);return powerState(await power.status());}},
    {path:"/krampus/power",scope:"krampus:power",summary:"Включить питание или перевести в сон",
      description:"Сон блокируется при незавершённой сессии. Ответ может занять до 50 секунд.",
      body:strict({action:z.enum(["wake","sleep"])}),example:{action:"wake"},output:powerOutput,
      async run({key,body}){
        await checkRoom(key);
        return powerState(await power.change(body.action).catch(e=>{
          if(e.message==="Сессия комнаты препятствует выключению")throw new ApiError(409,"ROOM_IN_USE");
          throw e;
        }));
      }},
    {path:"/krampus/command",scope:"krampus:control",summary:"Команды механизмов, света и игры",
      description:"Физическое управление. Перед выполнением проверьте состояние комнаты. Отправляйте команду без префикса ADMIN.",
      body:strict({command:z.enum(krampusCommands)}),example:{command:"STATUS"},output:accepted,
      async run({key,body}){await krampus(key,"command",{command:"ADMIN "+body.command});return {accepted:true};}},
    {path:"/krampus/sound",scope:"krampus:control",summary:"Проиграть звук или остановить воспроизведение",
      body:strict({sound:z.enum(["alert.mp3","calling.mp3","stop"])}),example:{sound:"stop"},output:accepted,
      async run({key,body}){await krampus(key,"sound",body.sound==="stop"?{action:"stop"}:{action:"play",...body});return {accepted:true};}},
    {path:"/rooms/:roomId/panel",params:room,scope:"rooms:read",summary:"Панель комнаты и показания по ID элементов",
      output:z.object({manifest:obj,values}),async run({key,params:{roomId}}){
        await checkRoom(key,roomId);
        const m=await manifest(roomId);
        return {manifest:m,values:panelValues(m,await agent(roomId,"control-panel",{operation:"state"}))};
      }},
    {path:"/rooms/:roomId/panel",params:room,scope:"rooms:control",summary:"Кнопка, переключатель или ползунок панели",
      description:"Используйте controlId из manifest. Для checkbox передайте checked, для slider — value. Управление Крампусом требует krampus:control.",
      body:strict({controlId:z.string().regex(/^[a-zA-Z0-9_-]{1,60}$/),checked:z.boolean().optional(),value:z.number().optional()}),
      example:{controlId:"light",checked:true},output:accepted,
      async run({key,params:{roomId},body}){
        await checkRoom(key,roomId);
        if(roomId===krampusRoomId&&!key.scopes.includes("krampus:control"))throw new ApiError(403,"SCOPE_REQUIRED");
        await agent(roomId,"control-panel",{operation:"execute",...body});
        return {accepted:true};
      }},
    {path:"/rooms/:roomId/command",params:room,scope:"rooms:control",summary:"Команда игры через агента комнаты",
      description:"Доступность зависит от списка команд агента. Для Крампуса также нужно krampus:control. Для передачи bookingId нужно bookings:read.",
      body:strict({action:z.enum(roomActions),payload:strict({bookingId:uuid.optional(),minutes:z.int().min(1).max(180).optional(),text:z.string().max(500).optional()}).optional()}),
      example:{action:"status"},output:accepted,async run({key,params:{roomId},body,nonce}){
        await checkRoom(key,roomId);
        if(roomId===krampusRoomId&&!key.scopes.includes("krampus:control"))throw new ApiError(403,"SCOPE_REQUIRED");
        if(body.payload?.bookingId&&!key.scopes.includes("bookings:read"))throw new ApiError(403,"SCOPE_REQUIRED");
        if(body.payload?.bookingId&&!(await db.query("SELECT id FROM bookings WHERE id=$1 AND room_id=$2",[body.payload.bookingId,roomId])).rows.length)
          throw new ApiError(404,"BOOKING_NOT_FOUND");
        await agent(roomId,"command",{id:nonce,roomId,...body});return {accepted:true};
      }},
    {path:"/time-to-grow/bookings",scope:"bookings:read",summary:"Брони Time to Grow за день",
      description:"Дата по местному времени. До 100 записей от провайдера. Контакты и данные анкет исключены.",
      query:strict({locationId:uuid,date:z.iso.date()}),
      output:z.object({items:z.array(z.object({externalId:z.string().nullable(),productName:z.string().nullable(),
        start:z.object({date:z.string(),time:z.string()}),end:z.object({time:z.string()}),size:z.number().nullable(),
        status:z.object({id:z.string(),name:z.string()}),incomplete:z.boolean()}))}),
      async run({query}){
        const club=(await db.query("SELECT external_id FROM locations WHERE id=$1",[query.locationId])).rows[0]?.external_id;
        if(!club||!/^[a-z0-9]{26}$/.test(club))throw new ApiError(409,"CLUB_NOT_CONFIGURED");
        return {items:await fetchTimeToGrowBookings(club,query.date).catch(()=>{throw offline();})};
      }},
    {path:"/statistics/players",scope:"sessions:read",summary:"Игроки и сессии по комнатам",
      description:"Период до 366 дней по времени начала сессии, from включительно, to исключительно. Отменённые игры исключены. Для числа игроков берётся ручная корректировка или число участников.",
      query:strict({locationId:uuid.optional(),from:z.iso.datetime({offset:true}),to:z.iso.datetime({offset:true})}),
      output:z.object({items:z.array(z.object({room_id:uuid,location_id:uuid,sessions:z.int(),players:z.int()}))}),
      async run({key,query}){
        if(Date.parse(query.to)-Date.parse(query.from)>366*86400000)throw new ApiError(400,"INVALID_RANGE");
        const {rows}=await db.query(`SELECT r.location_id,s.room_id,count(*)::int AS sessions,
          sum(coalesce(s.manual_player_count,(SELECT count(*) FROM session_participants p WHERE p.session_id=s.id)))::int AS players
          FROM sessions s JOIN rooms r ON r.id=s.room_id WHERE r.location_id=ANY($1::uuid[]) AND s.status<>'CANCELLED'
          AND s.started_at >= $2 AND s.started_at < $3 GROUP BY r.location_id,s.room_id ORDER BY r.location_id,s.room_id`,
          [query.locationId?[query.locationId]:key.location_ids,query.from,query.to]);
        return {items:rows};
      }},
    {path:"/vr/hardware",scope:"vr:read",summary:"Ошибки, загрузка и разряд VR-станций за 7 дней",
      description:"usage — процент занятости среди замеров онлайн, drain — расход заряда в процентных пунктах за час игры. null означает недостаточно данных.",
      output:z.object({samples:z.int(),stations:z.array(z.object({name:station,errors:z.int(),usage:z.int().nullable(),drain:z.int().nullable()}))}),
      async run({key}){
        const site=await vrSite(key);
        const samples=(await redis.lrange("vr-samples:"+site.id,0,-1)).map(s=>JSON.parse(s)).reverse().filter(s=>Date.now()-s.at<604800000);
        return {samples:samples.length,stations:hardwareStats(samples)};
      }},
    {path:"/vr/board",scope:"vr:read",summary:"Компьютеры, заряд шлемов, игры и таймеры",description:sp+"Время в секундах. null означает отсутствие показаний.",
      output:z.object({locationId:uuid,stations:z.array(stationData),active:z.array(activeGame),catalog:z.array(catalogItem)}),
      async run({key}){
        const access=await boardAccess(key),b=await board(access);
        return {...b,locationId:access.location.id,active:await timedGames(db,redis,access.location.id,b.active)};
      }},
    {path:"/vr/screens",scope:"vr:screens",summary:"Превью экранов VR-компьютеров",
      description:sp+"Кадры 384×216 в data URL. При первом опросе frame может быть null. Повторите через секунду.",
      output:z.object({stations:z.array(z.object({name:station,frame:z.string().nullable()}))}),
      async run({key}){
        const {stations}=await board(await boardAccess(key),true);
        return {stations:stations.map(s=>({name:s.name,frame:s.frame??null}))};
      }},
    {path:"/vr/desktop",scope:"vr:desktop",summary:"Одноразовый доступ к рабочему столу VR-компьютера",
      description:sp+"Полное управление мышью и клавиатурой. Передайте ticket как единственный Sec-WebSocket-Protocol на wss://<домен> + path с Origin https://<домен>. Подключитесь по RFB за 20 секунд. Сеанс до 15 минут. Пароли VNC и cookie ARVI не выдаются.",
      body:strict({station}),example:{station:"SP06"},output:z.object({ticket:z.string(),path:z.string(),expiresIn:z.int()}),
      async run({key,body}){
        const access=await boardAccess(key);
        const host=targetFor((await board(access,false,true)).stations,body.station);
        if(!host)throw new ApiError(409,"STATION_UNAVAILABLE");
        return {ticket:await desktopTicket(redis,host,key.created_by,access.location.id,key.id),
          path:"/api/vr/sankt-poelten/vnc",expiresIn:20};
      }},
    {path:"/vr/command",scope:"vr:control",summary:"Запуск и управление VR-игрой",body:vrInput,output:accepted,status:202,
      description:sp+"Для create берите revision, языки, режим, время и доступные станции из catalog[].launch. Возможны расходы по тарифу ARVI. Для других действий передайте session, game и полный members из active. Для join/leave укажите одну станцию в stations, для adjust — delta из controls.deltas. Между командами 15 секунд.",
      example:{action:"pause",game:"42",session:"123",members:["SP06"]},
      async run({key,body,nonce,req}){return vrCommand(req,await boardAccess(key),{...body,nonce,confirmed:true});}},
    {path:"/cameras/:cameraId/presets",scope:"cameras:read",params:{cameraId:uuid},summary:"Имена позиций поворотной камеры Tuya",
      output:z.object({presets:z.array(z.string())}),async run({params,key}){
        const camera=await scopedCamera(key,params.cameraId);
        if(camera.provider!=="TUYA")throw new ApiError(409,"PTZ_UNAVAILABLE");
        return {presets:(await cameraPresets.getPresets(params.cameraId)).map(p=>p.name)};
      }},
    {path:"/cameras/:cameraId/presets",scope:"cameras:control",params:{cameraId:uuid},summary:"Повернуть камеру в выбранную позицию",
      description:"Укажите точное имя из GET presets. Для камер без нативных позиций используется относительное движение.",
      body:strict({preset:z.string().min(1).max(80)}),example:{preset:"Entrance"},output:accepted,
      async run({params,key,body}){
        const camera=await scopedCamera(key,params.cameraId);
        if(camera.provider!=="TUYA")throw new ApiError(409,"PTZ_UNAVAILABLE");
        if(!(await cameraPresets.getPresets(params.cameraId)).some(p=>p.name===body.preset))throw new ApiError(404,"PRESET_NOT_FOUND");
        await cameraPresets.lookAtPreset(params.cameraId,body.preset).catch(()=>{throw offline();});
        return {accepted:true};
      }},
    {path:"/cameras/:cameraId/frame",scope:"cameras:frames",params:{cameraId:uuid},summary:"Кадр камеры через go2rtc",
      description:"Только зарегистрированные локальные потоки. Возвращает JPEG в data URL.",
      output:z.object({frame:z.string()}),async run({params,key}){
        const camera=await scopedCamera(key,params.cameraId);
        if(!/^[a-zA-Z0-9_-]{1,128}$/.test(camera.stream_key||""))throw new ApiError(409,"NO_LOCAL_STREAM");
        const url=new URL("/api/frame.jpeg",go2rtc);
        url.searchParams.set("src",camera.stream_key);
        try{
          const response=await request(url,{redirect:"error",signal:AbortSignal.timeout(6000)});
          if(!response.ok)throw offline();
          const chunks=[];
          let size=0;
          for await(const part of response.body){
            if((size+=part.length)>4000000)throw offline();
            chunks.push(part);
          }
          const data=Buffer.concat(chunks);
          if(data[0]!==255||data[1]!==216)throw offline();
          return {frame:"data:image/jpeg;base64,"+data.toString("base64")};
        }catch{throw offline();}
      }}
  ];
}
