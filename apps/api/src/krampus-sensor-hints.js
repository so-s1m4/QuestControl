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
  return JSON.stringify({v:2,card:card?.id??null,withTable,table,rule,mode,lidConflict});
}
