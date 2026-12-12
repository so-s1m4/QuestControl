import test from "node:test";
import assert from "node:assert/strict";
import {followupIntent,adaptHint,dialectFollowup} from "../src/krampus-followup.js";

const examples={
 repeat:["Мы не расслышали","Ich habe dich nicht gehört","I couldn’t hear you, please repeat","Повтори, я не расслышал","Можно повторить?","Повторите ещё раз","Я не услышал подсказку","Sag das bitte noch mal","Kannst du das wiederholen?","I hab di ned ghört","Sog's no amoi bitte","Could you say that again?","I didn't catch that","Please repeat the hint"],
 simplify:["Повтори, я не понял","Я вас не понимаю","Ich verstehe nicht, was meinen Sie damit.","Wir haben das nicht verstanden","I didn’t understand what you meant","Я не понял, объясни проще","Другими словами, пожалуйста","Я не понял","Kannst du das einfacher erklären?","I check des ned","Sag es mit anderen Worten","Can you say that in simpler words?","I don't get it","Please rephrase"],
 stronger:["Мы всё равно не понимаем, что делать","Дай ещё одну подсказку","Можно конкретнее?","I check des immer noch ned","Mia kemman nimma weiter","Kannst du genauer sein?","We're still stuck","I still don't understand","Another hint, please"]
};
for(const [intent,questions] of Object.entries(examples))test(intent+" in RU, DE, AT and EN",()=>{
 for(const q of questions)assert.equal(followupIntent(q),intent,q);
});
test("reports about another task are not playback requests",()=>{
 for(const q of ["Не расслышали маску","Мы снова потянули за шнур","I didn't hear the mask","Repeat the code","Den Spruch wiederholen?","Nochmal am Seil gezogen","Я не понял, где книга","We tried again","Ich komme beim Kessel nicht weiter"])assert.equal(followupIntent(q),null,q);
});
test("a paraphrase with no new detail is rejected even if otherwise allowed",async t=>{
 const old=process.env.KRAMPUS_OPENAI_API_KEY;
 process.env.KRAMPUS_OPENAI_API_KEY="fixture";
 t.after(()=>{if(old===undefined)delete process.env.KRAMPUS_OPENAI_API_KEY;else process.env.KRAMPUS_OPENAI_API_KEY=old;});
 const last={role:"krampus",text:"Look at the gate.",puzzle:"grid",coach:{stage:"grid/boards",specificity:5}};
 const book={cards:[{id:"grid",scene:"secret"}],dialogue:[last],language:"en",writer:"luna"};
 const calls=[];
 const reply=await adaptHint(book,"Simpler",last,"simplify",async(key,task,data,name)=>{
   calls.push(name);const input=JSON.parse(data);
   assert.equal(input.lastHint.text,last.text);
   if(name==="radio_understand")return {focus:"grid",explicitTask:false};
   if(name==="radio_plan")assert.equal(input.options["grid/boards"],5);
   return name==="radio_plan"?{stage:"grid/boards",answer:"Check the gate."}:{allowed:true,addsDetail:false};
 });
 assert.deepEqual(calls,["radio_understand","radio_plan","radio_check"]);assert.equal(reply,null);
});

test("ambiguous transcriptions require a preceding German hint",()=>{
 for(const [text,intent] of [["Sorgsno Amor, Bitte.","repeat"],["You check this net","simplify"],["Gib uns bitte noch Antith.","stronger"]]){
   assert.equal(dialectFollowup({text,unclear:true},"de"),intent);
   assert.equal(dialectFollowup({text,unclear:true},"en"),null);
   assert.equal(dialectFollowup({text,unclear:true},null),null);
 }
 assert.equal(followupIntent("Mia, Ke-Man, Nimmer weiter."),"stronger");
 assert.equal(dialectFollowup({text:"You check this net",unclear:false},"de"),null);
});

test("every puzzle keeps its context when the team asks for a clearer hint",async t=>{
 const old=process.env.KRAMPUS_OPENAI_API_KEY;
 process.env.KRAMPUS_OPENAI_API_KEY="fixture";
 t.after(()=>{if(old===undefined)delete process.env.KRAMPUS_OPENAI_API_KEY;else process.env.KRAMPUS_OPENAI_API_KEY=old;});
 const stages=["grid/locate","cup/balance","ankh/bear","crystal/mask","tiles/collect","elements/landscape",
   "knife/alphabet","tooth/tooth","book/book","ritual-table/places","lid/underLid"];
 const cards=stages.map(stage=>({id:stage.split("/")[0]}));
 for(const stage of stages){
   const puzzle=stage.split("/")[0],last={role:"krampus",puzzle,text:"Look here.",coach:{stage,specificity:2}};
   const book={cards,dialogue:[last],language:"en",writer:"luna"};
   const calls=[];
   const result=await adaptHint(book,"I don't understand",last,"simplify",async(key,task,data,name)=>{
     const input=JSON.parse(data);
     calls.push(name);
     assert.equal(input.lastHint.stage,stage);
     if(name==="radio_understand")return {focus:puzzle==="grid"?"book":"grid",explicitTask:false};
     if(name==="radio_plan"){
       assert.ok(Object.keys(input.options).every(id=>id.startsWith(puzzle+"/")));
       return {stage,answer:"Look for the matching sign."};
     }
     return {allowed:true,addsDetail:true};
   });
   assert.deepEqual(calls,["radio_understand","radio_plan","radio_check"]);
   assert.equal(result?.insight.stage,stage);
   assert.equal(result.insight.specificity,3);
   assert.equal(result.insight.origin,"luna");
 }
});

test("a rejected clarification cannot reuse the same recording as a fallback",async()=>{
 const last={role:"krampus",puzzle:"grid",text:"Look down!",coach:{stage:"grid/locate",specificity:1}};
 const book={cards:[{id:"grid",levels:{en:["Look down."]}}],dialogue:[last],language:"en",writer:"luna"};
 const result=await adaptHint(book,"I don't understand",last,"simplify",async()=>({stage:"grid/locate",answer:last.text}));
 assert.equal(result,null);
});

test("two failed model checks still give progressively clearer bear clues",async t=>{
 const old=process.env.KRAMPUS_OPENAI_API_KEY;
 process.env.KRAMPUS_OPENAI_API_KEY="fixture";
 t.after(()=>{if(old===undefined)delete process.env.KRAMPUS_OPENAI_API_KEY;else process.env.KRAMPUS_OPENAI_API_KEY=old;});
 const cards=[{id:"ankh",scene:"В горле есть отверстие, у зубов щель. В глубине пасти шнур."}];
 let last={role:"krampus",puzzle:"ankh",text:"Tastet im Maul des Bären nach der Schnur.",coach:{stage:"ankh/bear",specificity:1}};
 const book={cards,dialogue:[last],language:"de",writer:"luna"};
 for(const expected of [/hinten/i,/Loch/i]){
   const result=await adaptHint(book,"Ich verstehe nicht",last,"simplify",async()=>{throw Error("offline")});
   assert.match(result?.answer,expected);
   assert.equal(result.insight.stage,"ankh/bear");
   last={...last,coach:result.insight,text:result.answer};
   book.dialogue.push(last);
 }
});
