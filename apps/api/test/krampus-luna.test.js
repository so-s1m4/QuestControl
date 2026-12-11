import test from "node:test";
import assert from "node:assert/strict";
import {lunaChoice} from "../src/krampus-luna.js";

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
