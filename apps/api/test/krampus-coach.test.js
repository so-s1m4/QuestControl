import test from "node:test";
import assert from "node:assert/strict";
import {coach,coachContext,acceptable} from "../src/krampus-coach.js";

const now=Date.parse("2026-12-11T12:00Z");
const book=()=>({writer:"luna",language:"de",cards:[{id:"tiles",scene:"16 кубиков, рисунок в книге"},{id:"cup",scene:"Рецепт 3511"},{id:"grid"}]});
const hint=(stage,specificity,minutes)=>({role:"krampus",puzzle:stage.split("/")[0],coach:{stage,specificity},text:stage,at:new Date(now-minutes*60000)});
test("separate branches keep their own clocks and never count an interrupted hint",()=>{
 const b=book();
 b.dialogue=[hint("tiles/collect",1,9),hint("cup/order",1,2),{...hint("cup/order",4,1),delivery:"interrupted"}];
 const {options,memory}=coachContext(b,"Und jetzt?",undefined,now);
 assert.equal(options["tiles/collect"].specificity,5);
 assert.equal(options["cup/order"].specificity,2);
 assert.equal(options["cup/box"].specificity,1);
 assert.equal(memory.mask.stage,"tiles/collect");
 assert.deepEqual(coachContext(book(),"what next?").memory,{});
});
test("levels progress 1 to 5, timer and manual adjustment apply independently",()=>{
 const b=book();
 for(let i=1;i<=5;i++){
  assert.equal(coachContext(b,"?",undefined,now).options["grid/boards"].specificity,i);
  b.dialogue=[hint("grid/boards",i,0)];
 }
 b.started_at=new Date(now-58*60000);
 assert.equal(coachContext(b,"?",undefined,now).options["cup/order"].specificity,5);
 b.topicOverride="cup";
 const {options}=coachContext(b,"?",2,now);
 assert.equal(options["cup/order"].specificity,2);
 assert.equal(options["grid/boards"],undefined);
});
test("stale readings are excluded, historical mask contact survives removal",()=>{
 const b=book();
 b.evidence={fresh:false,readings:[{key:"mask",value:0}],events:[{action:"activatedMask"}]};
 const {sensors}=coachContext(b,"Что дальше?");
 assert.deepEqual(sensors,{readings:[],events:b.evidence.events});
});
test("reject secrets, repeated hints and long monologues",()=>{
 for(const a of ["Составьте слово в порядке звёзд на карте.","Follow the order on the star map.","Nehmt die Reihenfolge der Sterne.","D E M O S","3 5 1 1","Ostium apertum","One. Two. Three.","Check the book!"])
   assert.equal(acceptable(a,[{role:"krampus",text:"check the book"}]),false);
});
test("verified observations survive rejection and provider failure",async t=>{
 const old=process.env.KRAMPUS_OPENAI_API_KEY;
 process.env.KRAMPUS_OPENAI_API_KEY="test";
 t.after(()=>{if(old===undefined)delete process.env.KRAMPUS_OPENAI_API_KEY;else process.env.KRAMPUS_OPENAI_API_KEY=old;});
 const down=async()=>{throw Error("offline");};
 for(const [language,q,expected] of [["de","Mia ham vierzehn Würfel.",/2 Würfel/],["en","We tried 5311",/first two/],["ru","Нашли 14 кубиков",/ещё 2/]]){
   const p=await coach({...book(),language},q,undefined,down);
   assert.match(p.answer,expected);
 }
 const finalRoom={...book(),cards:[{id:"lid",scene:"Финальная сцена"}]};
 assert.match((await coach(finalRoom,"Wir haben alle fünf Sachen auf den Tisch gelegt. Was jetzt?",undefined,down)).answer,/Wartet/);
 assert.equal(await coach(finalRoom,"Noch nicht alle fünf Sachen auf den Tisch gelegt.",undefined,down),null);
 const water={...book(),cards:[{id:"elements",scene:"вода — водопад II"}]};
 assert.match((await coach(water,"Wasser auf fünf?",undefined,down)).answer,/Wasserfall/);
 assert.equal(await coach(book(),"14 Würfel fehlen",undefined,down),null);
 const b={...book(),language:"ru",evidence:{events:[{action:"activatedMask"}]}};
 assert.match((await coach(b,"Что дальше?",undefined,down)).answer,/книге/);
 assert.equal(await coach(book(),"Wir suchen Hilfe",undefined,async()=>({stage:"grid/boards",answer:"Schaut nach oben.",allowed:false})),null);
});

test("semantic interpretation sees delivered dialogue once and permits explicit revisits only",async t=>{
 const old=process.env.KRAMPUS_OPENAI_API_KEY;
 process.env.KRAMPUS_OPENAI_API_KEY="fixture";
 t.after(()=>{if(old===undefined)delete process.env.KRAMPUS_OPENAI_API_KEY;else process.env.KRAMPUS_OPENAI_API_KEY=old;});
 for(const explicitTask of [false,true]){
   const question=explicitTask?"Wie soll ich das wiegen?":"Und nun?";
   const b={...book(),currentQuestionRecorded:true,
     cards:[...book().cards,{id:"crystal"},{id:"ankh"},{id:"knife"}],
     dialogue:[{role:"player",text:"Rezept gefunden."},hint("cup/balance",2,4),
      {...hint("knife/map",1,1),delivery:"interrupted"},{role:"player",text:question}],
     evidence:{fresh:true,readings:[{key:"table4",value:0},{key:"table2",value:1}],
       events:[{key:"table2",before_value:1,after_value:0},{action:"pulledRope"}]}};
   const requests={};
   const plan=await coach(b,question,undefined,async(key,task,data,name)=>{
     requests[name]=JSON.parse(data);
     if(name==="radio_understand")return {explicitTask,focus:explicitTask?"cup":"crystal",meaning:"вопрос команды"};
     if(name==="radio_check")return {allowed:true};
     return {stage:explicitTask?"cup/balance":"crystal/mask",answer:explicitTask?"Legt Gewichte auf die andere Seite.":"Sucht das Zeichen auf der Maske."};
   });
   assert.deepEqual(Object.keys(requests),["radio_understand","radio_plan","radio_check"]);
   const input=requests.radio_plan;
   assert.deepEqual(input.dialogue.map(x=>x.text),["Rezept gefunden.","cup/balance"]);
   assert.equal(input.sensors,undefined);
   assert.equal(input.physical.ankhSeen,true);
   assert.deepEqual(input.completedBranches,["cup","ankh","grid"]);
   assert.deepEqual(requests.radio_check.dialogue,input.dialogue);
   assert.ok(requests.radio_check.cards.every(c=>explicitTask?c.id==="cup":["crystal","ankh","tiles"].includes(c.id)));
   assert.equal(input.approvedHint,undefined);
   assert.equal(Boolean(input.options["cup/balance"]),explicitTask);
   assert.equal(input.cards.find(c=>c.id==="grid").guide,undefined);
   assert.deepEqual(Object.keys(input.dialogue[0]),["role","text"]);
   assert.ok(input.options["knife/map"]&&input.options["crystal/mask"]);
   assert.equal(input.options["ankh/cord"],undefined);
   assert.equal(plan.insight.origin,"luna");
 }
});
