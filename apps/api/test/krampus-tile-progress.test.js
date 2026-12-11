import test from "node:test";
import assert from "node:assert/strict";
import {tileHint} from "../src/krampus-tile-progress.js";

test("tiles use confirmed prerequisites across turns without treating a clue as possession",()=>{
  const cards=[{id:"tiles",tileHints:["bear","pedestal","mask","listen","book","tiles"].map(en=>({en}))}];
  const answer=(question,dialogue=[],actions=[])=>tileHint({cards,dialogue},question,"en",{actions});
  assert.equal(answer("We have to find the ankh"),"bear");
  assert.equal(answer("Wir haben noch kein Kreuz gefunden."),"bear");
  assert.equal(answer("What about the symbols?",[{role:"assistant",text:"You have the ankh"}]),"bear");
  assert.equal(answer("What about the symbols?",[],["pulledRope"]),"pedestal");
  assert.equal(answer("What about the symbols?",[{role:"player",text:"У нас анг."}]),"mask");
  assert.equal(answer("Wir haben das Kreuz gefunden."),"mask");
  assert.equal(answer("Was jetzt?",[],["activatedMask"]),"book");
  assert.equal(answer("We heard the spell."),"book");
  assert.equal(answer("Wir haben den Spruch der Maske im Buch gefunden."),"tiles");
});

test("the ankh slot proves possession even after removal with no recorded pull",()=>{
  const cards=[{id:"tiles",tileHints:["bear","pedestal","mask","listen","book","tiles"].map(de=>({de}))}];
  const next=sample=>tileHint({cards},"Gib mir bitte noch einen Hinweis.","de",sample);
  assert.equal(next({success:true,result:{stale:false,values:{table4:0,rope:0}}}),"mask");
  assert.equal(next({events:[{key:"table4",before_value:0,after_value:1}]}),"mask");
  assert.equal(next({events:[{key:"table4",after_value:0}],actions:["activatedMask"]}),"book");
  assert.equal(next({success:true,result:{stale:true,values:{table4:0}}}),"bear");
});

test("what next after removing the ankh follows the mask's words into the book",async()=>{
  const {resolveTopic}=await import("../src/krampus-radio.js");
  const tiles={id:"tiles",tileHints:["bear","rope","mask","listen","book","tiles"].map(ru=>({ru}))};
  const book={cards:[tiles],evidence:{events:[{action:"activatedMask"}]},dialogue:[]};
  const {card}=await resolveTopic("Что дальше?",book,{puzzle:"crystal"});
  assert.equal(card,tiles);
  assert.equal(tileHint(book,"Что дальше?","ru",{actions:["activatedMask"],result:{values:{mask:0}}}),"book");
});
