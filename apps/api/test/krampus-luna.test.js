import test from "node:test";
import assert from "node:assert/strict";
import {lunaChoice,writeLunaHint} from "../src/krampus-luna.js";

test("Luna receives scoped game context and may select only an existing guide step",async t=>{
  const before=process.env.KRAMPUS_OPENAI_API_KEY;
  process.env.KRAMPUS_OPENAI_API_KEY="test-only";
  t.after(()=>{if(before===undefined)delete process.env.KRAMPUS_OPENAI_API_KEY;else process.env.KRAMPUS_OPENAI_API_KEY=before;});
  let chosen={puzzle:"tiles",guideStep:0};
  const book={writer:"luna",cards:[{id:"tiles",guide:[{hint:{de:"Hinweis"}}]}],language:"de",dialogue:[{role:"player",text:"Kreuz gefunden"}],evidence:{events:["pulledRope"]}};
  const mock=t.mock.method(globalThis,"fetch",async(url,options)=>{
    assert.equal(url,"https://api.openai.com/v1/responses");
    const data=JSON.parse(options.body),input=JSON.parse(data.input);
    assert.equal(data.model,"gpt-6-luna");assert.equal(data.store,false);
    assert.deepEqual(input.dialogue,book.dialogue);assert.deepEqual(input.cards,book.cards);assert.deepEqual(input.sensors,book.evidence);
    assert.deepEqual(book.lunaTrace.input,input);assert.equal(book.lunaTrace.instructions,data.instructions);
    return Response.json({output:[{content:[{type:"output_text",text:JSON.stringify(chosen)}]}]});
  });
  assert.deepEqual(await lunaChoice("Was jetzt?",book),{id:"tiles",step:0});
  assert.deepEqual(await lunaChoice("Was jetzt?",book),{id:"tiles",step:0});
  assert.equal(mock.mock.callCount(),1);assert.equal(book.lunaTrace.status,"cached");assert.deepEqual(book.lunaTrace.result,chosen);
  chosen={puzzle:"invented",guideStep:777};
  assert.equal(await lunaChoice("Different question",book),null);
  delete process.env.KRAMPUS_OPENAI_API_KEY;
  assert.equal(await lunaChoice("Offline",book),null);
});

test("spoken wording is grounded in the selected step and falls back when review fails",async t=>{
  const before=process.env.KRAMPUS_OPENAI_API_KEY;
  process.env.KRAMPUS_OPENAI_API_KEY="test-only";
  t.after(()=>{if(before===undefined)delete process.env.KRAMPUS_OPENAI_API_KEY;else process.env.KRAMPUS_OPENAI_API_KEY=before;});
  const card={id:"tiles",facts:"The chest contains a crystal."};
  const book={writer:"luna",language:"en",dialogue:[{role:"player",text:"We found the cross."}],evidence:{events:[]}};
  const approved="Hold your find to the matching mark on the mask.";
  let candidate="Your find has a shape. Hold it to the matching mark on the mask.",allowed=true;
  const mock=t.mock.method(globalThis,"fetch",async(_,options)=>{
    const data=JSON.parse(options.body),input=JSON.parse(data.input);
    assert.deepEqual(input.dialogue,book.dialogue);assert.deepEqual(input.sensors,book.evidence);
    assert.equal(input.approvedHint,approved);assert.equal(input.language,"en");
    assert.ok(!data.input.includes(card.facts));
    const checking=data.text.format.name==="review_hint";
    if(checking)assert.equal(input.answer,candidate);
    return Response.json({output:[{content:[{type:"output_text",text:JSON.stringify(checking?{allowed}:{answer:candidate})}]}]});
  });
  const ask=()=>writeLunaHint(book,card,"What do we do now?",approved,0);
  assert.equal(await ask(),candidate);
  candidate="Take the crystal from the chest.";allowed=false;
  assert.equal(await ask(),approved);assert.equal(book.writingTrace.allowed,false);
  mock.mock.mockImplementation(async()=>Response.json({}, {status:503}));
  assert.equal(await ask(),approved);
});
