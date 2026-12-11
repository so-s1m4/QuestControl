import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {guideReply,interpretGuide} from "../src/krampus-guide.js";

const migration=await readFile(new URL("../../../infra/postgres/migrations/076-krampus-dialogue-guide.sql",import.meta.url),"utf8");
const guide=JSON.parse(migration.split("$guide$")[1]).knife;
const card={id:"knife",name:"Звёзды",guide};

test("a report, a clarification and its answer select distinct next actions",async()=>{
  for(const [language,positive,negative] of [["ru","уже выбрали","ещё нет"],["de","haben wir","noch nicht"],["en","yes","not yet"]]){
    let memory=null;
    const turn=async(text)=>{
      const decision=await interpretGuide(text,card,memory,null);
      const result=guideReply(card,memory,decision,language,text);
      memory=result.memory;
      return result.answer;
    };
    assert.equal(await turn(guide[0].done[language]),guide[1].hint[language]);
    const stuck={ru:"Всё равно не понимаю",de:"I check des ned",en:"I still don't get it"}[language];
    assert.equal(await turn(stuck),guide[1].ask[language]);
    const pending=memory;
    assert.equal(await turn(negative),guide[1].hint[language]);
    memory=pending;
    assert.equal(await turn(positive),guide[2].hint[language]);
    assert.equal(await turn(guide[2].done[language]),guide[3].hint[language]);
    assert.equal(memory.turns.length,2);
  }
});
