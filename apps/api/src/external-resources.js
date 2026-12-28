// SQL identifiers and projections are entirely server-owned. Omit configuration,
// credentials, free-form snapshots and file contents even for a fully scoped key.
import {z} from "zod/v4";
import {krampusRoomId} from "./krampus-power.js";

const uuid=z.string().uuid(), time=z.iso.datetime({offset:true});
const page={
  locationId:uuid.optional(), id:uuid.optional(),
  limit:z.coerce.number().int().min(1).max(200).default(50),
  offset:z.coerce.number().int().min(0).max(1000000).default(0)
};
const byRoom="JOIN rooms r ON r.id=t.room_id";
const camera="cameras t LEFT JOIN rooms r ON r.id=t.room_id";
const lists=[
  ["locations","sites:read","Локации и часовые пояса","locations t","id name timezone","t.id"],
  ["rooms","sites:read","Комнаты и зоны","rooms t","id location_id name kind status capacity"],
  ["zones","sites:read","Зоны на плане локации и координаты","plan_zones t","id location_id room_id name type color x y width height"],
  ["games","sites:read","Активные игры","games t "+byRoom,"id room_id name","r.location_id","t.is_active"],
  ["devices","devices:read","Устройства и последнее подключение","devices t "+byRoom,"id room_id name type status last_seen","r.location_id"],
  ["integrations","devices:read","Состояние интеграций","integrations t","id location_id name type status last_health_at"],
  ["local-sites","devices:read","Локальные панели","local_sites t "+byRoom,"id room_id name enabled","r.location_id"],
  ["cameras","cameras:read","Камеры без адресов и паролей",camera,"id room_id name provider status","COALESCE(t.location_id,r.location_id)","t.archived_at IS NULL"],
  ["doorbells","devices:read","Вызовы кнопки помощи","doorbell_calls t "+byRoom,"id room_id camera_id status rang_at acknowledged_at","r.location_id",null,"rang_at"],
  ["voice-hints","rooms:read","Записанные подсказки","voice_hints t "+byRoom,"id room_id name content_type size_bytes created_at","r.location_id",null,"created_at"],
  ["sessions","sessions:read","История сессий и сохранённые таймеры","sessions t "+byRoom,"id room_id booking_id game_id status started_at ended_at remaining_seconds manual_player_count","r.location_id",null,"started_at"],
  ["sessions/active","sessions:read","Идущие и приостановленные сессии","sessions t "+byRoom,"id room_id game_id status started_at remaining_seconds","r.location_id","t.status IN ('RUNNING','PAUSED')","started_at"],
  ["bookings","bookings:read","Локальные и импортированные брони","bookings t "+byRoom,"id room_id game_id product_name starts_at ends_at players confirmed external_source","r.location_id",null,"starts_at"],
  ["booking-contacts","contacts:read","Имя и телефон заказчика по ID брони","bookings t "+byRoom,"id room_id customer_name customer_phone starts_at","r.location_id",null,"starts_at"],
  ["payments","payments:read","Оплата по ID брони в сотых долях валюты","bookings t "+byRoom,"id room_id starts_at amount_cents currency payment_status","r.location_id",null,"starts_at"],
  ["inventory","inventory:read","Остатки и минимальные запасы","inventory_items t","id location_id zone_id name category unit quantity minimum_quantity storage updated_at",undefined,"t.is_active","updated_at"],
  ["inventory/movements","inventory:read","Изменения остатков без служебных комментариев","inventory_movements t JOIN inventory_items i ON i.id=t.item_id","id item_id delta quantity_after operation_count created_at last_event_at","i.location_id",null,"last_event_at"],
  ["assets","inventory:read","Электроника и места хранения","inventory_assets t","id location_id zone_id name expected_storage label_scanned_at",undefined,"t.retired_at IS NULL"],
  ["inventory-counts","inventory:read","Сроки инвентаризации","inventory_counts t","id location_id starts_at due_at completed_at",undefined,null,"starts_at"],
  ["staff","staff:read","Сотрудники, назначенные на локации","users t JOIN user_locations ul ON ul.user_id=t.id","id display_name","ul.location_id","t.is_active AND t.deleted_at IS NULL"],
  ["shifts","staff:read","График работы","work_shifts t","id user_id location_id starts_at ends_at responsibility",undefined,null,"starts_at"],
  ["work-time","staff:read","Отработанное время","work_time_entries t","id user_id location_id arrived_at left_at",undefined,null,"arrived_at"],
  ["documents","compliance:read","Реестр документов локации","compliance_documents t","id location_id title kind created_at",undefined,null,"created_at"],
  ["checks","compliance:read","Статусы проверок","compliance_checks t","id location_id audit_id status opens_on due_date completed_at",undefined,null,"created_at"],
  ["vr/launches","vr:read","Запуски по бронированиям","(SELECT nonce AS id,location_id,game_name,stations,mode,minutes,requested_at,state FROM vr_booking_launches) t","id location_id game_name stations mode minutes requested_at state",undefined,null,"requested_at"],
  ["vr/history","vr:read","Журнал игр VR","vr_session_logs t","id location_id game_name stations status started_at ended_at duration_seconds",undefined,null,"started_at"],
  ["krampus/sensor-history","krampus:read","Изменения датчиков, записанные наблюдателем во время игры",
    "krampus_sensor_event t JOIN sessions s ON s.id=t.session_id JOIN rooms r ON r.id=s.room_id",
    "session_id key before_value after_value measured_at","r.location_id",`r.id='${krampusRoomId}'`,"measured_at"],
  ["krampus/events","krampus:read","Первые срабатывания механизмов в сессии",
    "krampus_radio_action t JOIN sessions s ON s.id=t.session_id JOIN rooms r ON r.id=s.room_id",
    "session_id action observed_at","r.location_id",`r.id='${krampusRoomId}'`,"observed_at"]
];

function fieldType(key){
  let type=z.string();
  if(key==="id"||key.endsWith("_id"))type=uuid;
  if(key.endsWith("_at")||key==="last_seen")type=time;
  if(["duration_seconds","operation_count","minutes","capacity","remaining_seconds","manual_player_count","players","size_bytes","amount_cents"].includes(key))type=z.int();
  if(["enabled","confirmed"].includes(key))type=z.boolean();
  if(key.endsWith("_value"))type=z.union([z.number(),z.string(),z.boolean()]);
  if(key==="stations")type=z.array(z.string());
  return ["id","location_id"].includes(key)?type:type.nullable();
}

export function collections(db){
  return lists.map(([path,scope,summary,source,fields,location="t.location_id",condition,date])=>{
    const names=fields.split(" "), columns=names.map(n=>"t."+n);
    if(!names.includes("location_id"))columns.push(location+" AS location_id");
    const id=names.includes("id")?"t.id":"t.session_id";
    const room=names.includes("room_id")?"t.room_id":null;
    const query=z.strictObject({...page,...(room?{roomId:uuid.optional()}:{}),
      ...(names.includes("item_id")?{itemId:uuid.optional()}:{}),
      ...(date?{from:time.optional(),to:time.optional()}:{} )});
    const item=z.object({...Object.fromEntries(names.map(n=>[n,fieldType(n)])),location_id:uuid});
    return {path:"/"+path,scope,summary,query,
      description:"Список с постраничной выдачей. "+(date?"Интервал по "+date+" от from включительно до to исключительно. Новые записи первыми. ":"")+
        (id==="t.session_id"?"Параметр id фильтрует по сессии. ":"")+
        (path.startsWith("sessions")?"remaining_seconds хранит исходный таймер. Для RUNNING вычтите время с started_at.":""),
      output:z.object({items:z.array(item),nextOffset:z.int().nullable()}),
      async run({key,query:q}){
        const args=[key.location_ids], where=[location+" = ANY($1::uuid[])"];
        if(condition)where.push(condition);
        function filter(column,op,value){
          if(value!==undefined)where.push(column+op+"$"+args.push(value));
        }
        filter(location,"=",q.locationId);
        filter(id,"=",q.id);
        if(room)filter(room,"=",q.roomId);
        if(q.itemId)filter("t.item_id","=",q.itemId);
        if(date){
          filter("t."+date,">=",q.from);
          filter("t."+date,"<",q.to);
        }
        const order=[...(date?["t."+date+" DESC NULLS LAST"]:[]),id,location];
        if(id==="t.session_id")order.push(names.includes("key")?"t.key":"t.action");
        const {rows}=await db.query(`SELECT ${columns.join(",")} FROM ${source}
          WHERE ${where.join(" AND ")} ORDER BY ${order.join(",")}
          LIMIT $${args.push(q.limit+1)} OFFSET $${args.push(q.offset)}`,args);
        return {items:rows.slice(0,q.limit),nextOffset:rows.length>q.limit?q.offset+q.limit:null};
      }};
  });
}
