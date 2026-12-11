import {tableReading,tableReadingKey} from "./krampus-table.js";

// Keys are the positions in the Arduino SENSORS frame as named by the Pi.
const binaryKeys=new Set([
  "game","start","tableTop","tableBottom","mortar","mask","bearItem","rope","ir",
  ...[1,2,3,4].flatMap(n=>["plate"+n+"Move","plate"+n+"Home"])
]);
export function sensorValue(response,key){
  if(response?.actions?.includes(key))return 1;
  const sample=response?.result;
  if(!response?.success||sample?.stale!==false||sample.ok===false)return null;
  const n=sample.values?.[key];
  if(binaryKeys.has(key))return n===0||n===1?n:null;
  if(!Number.isInteger(n)||n<0||n>1023)return null;
  if(key==="bearHead")return n>200?"raised":n<100?"lowered":"between";
  if(key==="puzzle15")return n<=428?"triggered":"above";
  return null;
}
export function matchingRule(card,sample){
  return card?.sensorHints?.findIndex(rule=>rule.when.every(([key,value])=>sensorValue(sample,key)===value))??-1;
}

// Store the decision that mattered to this hint. Noise on unrelated sensors and
// ADC fluctuations within the same threshold must not invalidate an approval.
export function hintReading(card,sample,withTable){
  const mode=sensorValue(sample,"game");
  const rule=matchingRule(card,sample);
  const table=withTable?tableReadingKey(tableReading(sample)):null;
  const lidConflict=["ritual-table","lid"].includes(card?.id)&&
    sensorValue(sample,"tableTop")===1&&sensorValue(sample,"tableBottom")===1;
  const tileProgress=card?.id==="tiles"&&card.tileHints?[
    !!sample?.actions?.includes("pulledRope"),!!sample?.actions?.includes("activatedMask"),
    sample?.success===true&&sample.result?.stale===false&&sample.result?.ok!==false&&sample.result?.values?.table4===0
  ]:undefined;
  return JSON.stringify({tileProgress,v:2,card:card?.id??null,withTable,table,rule,mode,lidConflict});
}

const meanings={
  tableTop:"Верхний концевик крышки",tableBottom:"Нижний концевик крышки",mortar:"Вход ступы",
  rope:"Верёвка медведя, 1 — натянута",ir:"ИК-вход медведя",mask:"Геркон маски",bearItem:"Геркон у медведя",
  bearHead:"Аналоговый вход пасти: выше 200 поднята, ниже 100 опущена",puzzle15:"Поле рун: значение до 428 включительно достигает порога",
  start:"Кнопка старта",game:"Режим контроллера: 1 — игра",spareTable:"A6: назначение неизвестно, только диагностика",
  ropePullAgeMs:"Миллисекунды с последней тяги в этой игре, -1 — тяги не зафиксировано"
};
for(const [i,name] of ["кристалл","книга","кубок","нож","анкх"].entries())meanings["table"+i]="Место предмета «"+name+"», 0 — занято";
for(let n=1;n<=4;n++){
  meanings["plate"+n+"Move"]="Контакт движения диска "+n;
  meanings["plate"+n+"Home"]="Контакт исходного положения диска "+n;
}
export function sensorEvidence(sample){
  return {fresh:sample?.success===true&&sample.result?.stale===false&&sample.result?.ok!==false,
    measuredAt:sample?.result?.updatedAt??null,
    readings:Object.entries(meanings).map(([key,meaning])=>({key,meaning,value:sample?.result?.values?.[key]??null})),
    events:sample?.events??[]};
}

export function ropeDisagreement(text,sample){
  const value=sensorValue(sample,"rope");
  if(value===null)return null;
  const pulling=/(?:держим|держу|halten|halte|holding).{0,30}(?:вер[её]в|seil|schnur|rope|cord)/iu.test(text);
  const released=/(?:отпустили|отпустил|losgelassen|released|let go)/iu.test(text)&&/(?:вер[её]в|seil|schnur|rope|cord)/iu.test(text);
  if(pulling&&!released&&value===0||released&&value===1)
    return "Игроки сообщили: «"+text+"». Датчик верёвки показывает: "+(value?"натянута":"отпущена")+". Проверьте с командой.";
  return null;
}
