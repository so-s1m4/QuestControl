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
  assert.equal(answer("Was jetzt?",[],["activatedMask"]),"listen");
  assert.equal(answer("We heard the spell."),"book");
  assert.equal(answer("Wir haben den Spruch der Maske im Buch gefunden."),"tiles");
});
