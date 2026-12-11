import test from "node:test";
import assert from "node:assert/strict";
import {resolveTopic} from "../src/krampus-radio.js";

test("the spoken clarification after the gate advances when Luna has no puzzle",async t=>{
  const before=process.env.KRAMPUS_OPENAI_API_KEY;
  process.env.KRAMPUS_OPENAI_API_KEY="fixture";
  t.after(()=>{if(before===undefined)delete process.env.KRAMPUS_OPENAI_API_KEY;else process.env.KRAMPUS_OPENAI_API_KEY=before;});
  t.mock.method(globalThis,"fetch",async()=>Response.json({output:[{content:[{type:"output_text",text:'{"puzzle":"","guideStep":-1}'}]}]}));
  const book={writer:"luna",language:"de",cards:[],dialogue:[{role:"krampus",puzzle:"grid",text:"Prüfe die Stäbe unten rechts."}]};
  const through="Okay, ich bin schon zwanzig Minuten auf anderer Seite, aber ich verstehe nicht, was ich weitermachen soll.";
  assert.match((await resolveTopic(through,book,{puzzle:"grid"})).prompt.de,/anderen Seite/);
  book.dialogue.push({role:"player",text:through},{role:"krampus",text:"Was seht ihr gerade oder was habt ihr eben ausprobiert?"});
  const question="Ich habe schon sehr viel ausprobiert. Ich sehe ganze Quest, was soll ich machen?";
  const next=await resolveTopic(question,book,null);
  assert.match(next.prompt.de,/einen Gegenstand/);assert.match(next.reason,/прошла решётку/);
  book.cards=[{id:"ankh",name:"Bär",keywords:[],signs:"",difficulty:""}];
  assert.equal((await resolveTopic(question,book,null)).card.id,"ankh");
  book.evidence={events:[{action:"pulledRope"}]};
  assert.match((await resolveTopic(question,book,null)).prompt.de,/einen Gegenstand/);
  book.dialogue.push({role:"krampus",text:next.prompt.de});
  assert.match((await resolveTopic(question,book,null)).prompt.de,/Spielleitung/);
});

test("Luna suggests an opening clue when no topic is known and skips completed or heard suggestions",async()=>{
  const cards=["grid","ankh","cup","elements"].map(id=>({id,levels:{de:[id+" Hinweis"]}}));
  const book={writer:"luna",language:"de",cards};
  const ask=()=>resolveTopic("Hallo, wie brauchen wir einen Tipp?",book,null);
  assert.equal((await ask()).card.id,"grid");
  book.dialogue=[{role:"player",text:"Ich bin schon auf der anderen Seite."},{role:"krampus",puzzle:"ankh",text:"Bär"}];
  assert.equal((await ask()).card.id,"cup");
  book.evidence={fresh:true,events:[{action:"pulledRope"}],readings:[{key:"mortar",value:1}]};
  const next=await ask();assert.equal(next.card.id,"elements");assert.equal(next.suggested,true);
});
