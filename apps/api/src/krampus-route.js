// Rebuild from this session on each request. A spoken hint selects a topic,
// never proves possession or completion. Initial LOW slots can predate play.
import {tileStage} from "./krampus-tile-progress.js";
import {tableItems} from "./krampus-table.js";

const cup=/kessel|mörser|trank|rezept|waage|wiegen|gewicht|zutat|kelch|cauldron|mortar|potion|recipe|scales?|weigh|ingredient|goblet|котл|котел|ступ[уаиц]|зель|рецепт|весы|взвес|ингредиент|кубок/u;
const bear=/bär|maul|schnur|seil|bear|mouth|rope|cord|медвед|паст[ьи]|верев|шнур/u;
const tooth=/zahn|tooth|зуб/u;
const mask=/ankh|анкх|анх|mask|маск/u;
const tiles=/würfel|runen|spruch|cubes?|runes?|spell|кубик|руны|заклинан/u;
const stars=/stern|buchstab|alphabet|kryptex|cryptex|stars?\b|letters?|звезд|букв|алфавит|криптекс/u;
const elements=/\buhr(?:en)?\b|scheib|wasserfall|dial|clock|waterfall|час[ыао]|стихи|водопад/u;
const landscape=/landschaft|landscape|пейзаж|ландшафт/u;
const picture=/\bbild\b|picture|painting|картин/u;
const skyMap=/stern(?:en)?karte|star (?:map|chart)|звездн\S* карт|карт\S* звезд/u;
const besideMap=/neben der sternkarte|next to the star map|рядом со? звездн/u;
const greek=/griech|greek|греческ/u;
const letters=/buchstaben|letters|букв/u;
const bookPage=/im buch|in the book|в книге/u;
const gate=/gitter|bretter|grate|gate|решетк|дощеч/u;
const found=/gefunden|genommen|bekommen|gelesen|entziffert|found|got |took |read |нашл|нашел|взял|получил|прочита/u;
const owns=/haben (?:jetzt |schon )?(?:einen?|den|das|die) |have (?:a |the )|у нас (?:уже )?есть/u;
const negative=/\b(?:nicht|nichts|kein\w*|noch nicht|nicht mehr|ned|net|nix|ohne|wenn|if|no|not|never|without|haven.t|didn.t|need|suchen|looking for|müssen|soll\w*|how|wie|wo|where|missing|fehlt)\b|(?:^|\s)(?:не|нет|если|как|где|ищем|нужен|надо|нужно)\s/u;
const clean=text=>text.toLowerCase().replace(/ё/g,"е").trim();

export function passedGate(text){
  return clean(text).split(/[.!?;,]+|\b(?:aber|but)\b| но /u).some(q=>!negative.test(q)&&
    /\b(?:bin|sind|samma) (?:eh |ja )?(?:schon|bereits) (?:(?:seit )?(?:[0-9]+|[a-zäöü]+) minuten? )?(?:auf (?:der )?andere[nr]? seite|drüben|durch|drinnen|drin)\b|\b(?:already (?:on the other side|through|inside)|got (?:through|past) the gate)\b|(?:мы|я) (?:уже )?(?:на другой стороне|прошли|прошел|прошла|пролезли)(?: решетку| через лаз|$)/u.test(q.trim()));
}

function reports(dialogue,question){
  const flags=new Set();
  let focus;
  for(const turn of [...dialogue,{role:"player",text:question}]){
    if(turn.role==="krampus"){focus=turn.puzzle;continue;}
    if(turn.role!=="player")continue;
    const text=clean(turn.text);
    if(passedGate(text))flags.add("passed");
    for(const q of text.split(/[.!;,]|\b(?:aber|but)\b| но /u)){
      if(q.includes("?")||negative.test(q))continue;
      const have=found.test(q)||owns.test(q);
      if(/code|код/u.test(q)&&/haben|found|got|есть|составил|получил/u.test(q))flags.add("code");
      if(/eingestellt|set all|выставил/u.test(q)&&/vier|four|четыре|4/u.test(q))flags.add("dials");
      const seen=have||/sehen|sehe|we see|can see|видим|вижу|нашла|нашли|haben |have |есть /u.test(q);
      if(seen&&(landscape.test(q)||picture.test(q)&&(besideMap.test(q)||!stars.test(q)&&(focus==="elements"||elements.test(q)||/element/u.test(q)))))flags.add("landscape");
      if(seen&&skyMap.test(q)&&!besideMap.test(q))flags.add("skyMap");
      if(/karte|map|карт[уеыао]/u.test(q)&&stars.test(q)&&/zugeordnet|matched|сопоставил/u.test(q))flags.add("matched");
      if(letters.test(q)){
        if(/übersetzt|translated|перевел|переводили/u.test(q)||seen&&/latein|latin|латин/u.test(q))flags.add("letters");
        else if(seen&&(greek.test(q)||skyMap.test(q)||/auf der karte|on the map|на карте/u.test(q)))flags.add("greek");
        else if(have||/habe[n]? (?:schon )?buchstaben|have (?:some )?letters|есть буквы/u.test(q)){
          flags.add(!flags.has("skyMap")&&!flags.has("matched")&&!flags.has("greek")&&/wort|word|слов/u.test(text)?"letters":"greek");
        }
      }
      if(/maske|mask|маск/u.test(q)&&/angelegt|drangehalten|приложил|held .*against|touched/u.test(q)&&/ankh|анкх|анх/u.test(q))flags.add("contact");
      if(tooth.test(q)&&have&&!/lücke|gap|дырк|пробел|отсутств|missing/u.test(q))flags.add("tooth");
      if(/schnur|seil|rope|cord|верев|шнур/u.test(q)&&/gefunden|spür|fühl|feel|found|нашл|нащуп|чувств/u.test(q))flags.add("cord");
      if(/bewegt|moved|двигал|сдвин/u.test(q)&&gate.test(q))flags.add("boards");
      if(/eingesetzt|inserted|вставил/u.test(q)&&/mörser|mortar|ступу/u.test(q))flags.add("mortar");
      if(/trank|potion|зель/u.test(q)&&(have||/знаем название|know the name|kennen den namen/u.test(q)))flags.add("potion");
      if(have&&(/rezept|recipe|рецепт/u.test(q)||focus==="cup"&&bookPage.test(q)))flags.add("recipe");
      if(/gewogen|weighed|взвесил/u.test(q))flags.add("weighed");
      if(/aufgeschlagen|gefunden|found|открыли|нашли/u.test(q)&&/buch|book|книг/u.test(q)&&/bild|pattern|рисун|схем/u.test(q))flags.add("pattern");
      if(/ziffer|digit|цифр/u.test(q)&&/notiert|written|записал/u.test(q)&&focus==="cup")flags.add("digits");
      if(/alle 16|all 16|все 16/u.test(q)&&tiles.test(q))flags.add("allTiles");
      if(/wort|word|слово/u.test(q)&&/gebildet|erraten|formed|guessed|составил|угадал/u.test(q))flags.add("word");
      if(/schlüssel|\bkey\b|ключ/u.test(q)&&have)flags.add("key");
      if(have)for(const item of tableItems){
        // The recipe uses crystals, distinct from the artifact inside the chest.
        if(item.card==="crystal"&&/kristalle|crystals|кристалл[ыио]|zutat|ingredient|ингредиент|rezept|recipe|рецепт|waage|весы|scales/u.test(q))continue;
        if(q.split(/[^\p{L}]+/u).some(w=>item.words.test(w)))flags.add(item.card);
      }
    }
  }
  return flags;
}

// Guide indexes refer to the room book. A checkpoint may use a more precise
// entry of the same card (sensor hint, level or observation).
const guide={
 "grid/locate":0,"grid/boards":0,"grid/passage":1,
 "ankh/bear":0,"ankh/cord":1,"ankh/base":2,"crystal/mask":1,
 "tiles/spell":0,"tiles/collect":1,"tiles/pattern":1,
 "cup/mortar":0,"cup/recipe":1,"cup/balance":2,"cup/digits":2,"cup/order":2,
 "elements/landscape":0,"elements/dials":1,"knife/stars":0,"knife/map":1,
 "knife/symbols":2,"knife/word":3,"knife/cryptex":4,"tooth/tooth":0,
 "ritual-table/places":0,"lid/scene":0,"lid/underLid":1,"book/book":0
};
const targets={
 "grid/locate":/gitter|gate|grate|реш[её]тк/iu,
 "grid/boards":/brett|bretter|board|дощеч|пруть|stäbe|bars/iu,
 "grid/passage":/reihenfolge|order|поряд/iu,
 "ankh/bear":/maul|mouth|паст/iu,"ankh/cord":/zieh|pull|потян/iu,
 "ankh/base":/sockel|base|основан|подставк|постамент|pedestal/iu,
 "crystal/mask":/mask|маск/iu,"tiles/spell":/buch|book|книг/iu,
 "tiles/collect":/würfel|cube|кубик/iu,"tiles/pattern":/bild|pattern|рисунк|схем/iu,
 "tiles/chest":/truhe|chest|сундук/iu,
 "cup/mortar":/mörser|mortar|ступ/iu,"cup/potion":/kessel|cauldron|кот[её]л|котл/iu,
 "cup/recipe":/rezept|recipe|рецепт/iu,"cup/balance":/waag|gewicht|schale|weights?|scale|\bpan\b|чаш|вес[аы]|гир/iu,
 "cup/digits":/ziffer|digit|цифр/iu,"cup/order":/reihenfolge|order|поряд/iu,
 "elements/landscape":/landschaft|landscape|пейзаж|bild|picture|картин/iu,
 "elements/dials":/römisch|roman|римск/iu,
 "knife/stars":/sternkarte|star map|зв[её]здн\S* карт/iu,
 "knife/map":/karte|map|карт/iu,"knife/symbols":/buchstab|letter|букв/iu,
 "knife/alphabet":/alphabet|алфавит/iu,
 "knife/word":/wort|word|слов/iu,"knife/cryptex":/ring|zylinder|криптекс|кольц|cylinder/iu,
 "tooth/redLight":/tischbein|table leg|ножк/iu,"lid/exit":/schloss|lock|замок/iu
};
export function fitsStage(stage,answer){
  if(targets[stage]&&!targets[stage].test(answer))return false;
  if(stage==="knife/alphabet"&&!/buch|book|книг/iu.test(answer))return false;
  if(stage==="knife/symbols"&&!/karte|map|карт/iu.test(answer))return false;
  if(stage==="ankh/bear"&&/zahn|tooth|зуб|tischbein|table leg|ножк/iu.test(answer))return false;
  if(/^cup\/(balance|digits|order)$/.test(stage)&&/kessel|cauldron|mörser|mortar|кот[её]л|ступ|(?:such|find|ищ|найд).{0,30}(?:rezept|recipe|рецепт|buch|book|книг)/iu.test(answer))return false;
  if(stage==="crystal/mask"&&/seil|schnur|rope|шнур|вер[её]в/iu.test(answer))return false;
  return true;
}

export function progressRoute(book,input,clarifyStage){
  const {dialogue,question,sensors}=input;
  const last=dialogue.findLast(t=>t.role==="krampus"&&t.puzzle);
  const flags=reports(dialogue,question);
  const has=k=>flags.has(k);
  const values=Object.fromEntries(sensors.readings.map(r=>[r.key,r.value]));
  const actions=sensors.events.map(e=>e.action).filter(Boolean);
  const placed=i=>values["table"+i]===0;
  const acquired=i=>placed(i)||sensors.events.some(e=>e.key==="table"+i&&e.before_value===1&&e.after_value===0);
  const tile=tileStage(book,question,{actions,events:sensors.events,result:{values,stale:false},success:true});
  const maskDone=actions.includes("activatedMask")||tile>=4||values.mask===1;
  const ankh=tile>=2||has("ankh");
  const toothDone=actions.includes("triggeredTooth");
  const collected=actions.includes("reachedTileThreshold");
  const finished={cup:acquired(2)||has("cup"),mask:acquired(0)||has("crystal"),stars:acquired(3)||has("knife")};
  const q=clean(question);
  const cupStep=has("code")?"cup/box":has("digits")?"cup/order":has("weighed")?"cup/digits":has("recipe")?"cup/balance":
    has("potion")?"cup/recipe":values.mortar===1||has("mortar")?"cup/potion":"cup/mortar";
  const maskStep=collected?"tiles/chest":has("allTiles")&&(maskDone||has("pattern"))?"tiles/pattern":tile>=5||has("pattern")?"tiles/collect":
    maskDone?"tiles/spell":ankh||has("contact")?"crystal/mask":tile===1?"ankh/base":has("cord")?"ankh/cord":"ankh/bear";
  const aligned=[1,2,3,4].every(n=>values["plate"+n+"Home"]===1);
  const skyStep=has("greek")?"knife/alphabet":has("matched")?"knife/symbols":has("skyMap")?"knife/map":"knife/stars";
  const dialStep=has("landscape")?"elements/dials":"elements/landscape";
  const starStep=toothDone?"tooth/redLight":has("tooth")?"tooth/tooth":has("word")?"knife/cryptex":has("letters")?"knife/word":
    aligned||has("dials")||skyStep!=="knife/stars"?skyStep:dialStep;
  const steps={cup:cupStep,mask:maskStep,stars:starStep};
  const all=[0,1,2,3,4].every(placed);
  const branch=({ankh:"mask",tiles:"mask",crystal:"mask",cup:"cup",elements:"stars",knife:"stars",tooth:"stars"})[last?.puzzle]??(
    aligned||has("landscape")||has("dials")||skyStep!=="knife/stars"||has("tooth")||toothDone||has("letters")||has("word")?"stars":
    tile||collected||has("pattern")||maskDone?"mask":has("recipe")||has("mortar")||has("weighed")||values.mortar===1?"cup":null);
  const passed=maskDone||has("passed")||has("contact")||tile>0||values.mortar===1||collected||toothDone||has("recipe")||has("tooth");
  const missingTooth=tooth.test(q)&&/fehl|missing|не хватает|нет зуб/u.test(q);
  // "Elemente" can mean ingredients on a recipe page. A clock/dial
  // is a change of topic, a vague reference to elements alone is not.
  const recipePage=branch==="cup"&&has("recipe")&&bookPage.test(q)&&!elements.test(q)&&!stars.test(q)&&!tiles.test(q);
  const specific=recipePage||/[0-9]\s*цифр|код шкатул|zahlencode/u.test(q)||cup.test(q)?"cup":tiles.test(q)||mask.test(q)?"mask":stars.test(q)||elements.test(q)||landscape.test(q)||skyMap.test(q)||/element/u.test(q)&&branch!=="cup"?"stars":
    tooth.test(q)?has("tooth")||toothDone?"stars":"mask":bear.test(q)?"mask":null;
  let stage;
  if(has("key"))stage="lid/exit";
  else if(values.tableTop===1)stage="lid/underLid";
  else if(all)stage="lid/scene";
  else if(finished.cup&&/kelch|goblet|кубок/u.test(q)&&!/(waage|весы|scales|rezept|recipe|рецепт)/u.test(q))stage="ritual-table/places";
  else if(/messer|knife|нож(?:а|ом)?(?: |$)/u.test(q)&&finished.stars)stage="ritual-table/places";
  else if(specific==="cup"){
    stage=cupStep;
    if(/waage|wiegen|wiegst|weigh|scales?|весы|взвес/u.test(q)&&!has("weighed")&&!has("digits")&&!has("code"))stage="cup/balance";
  }
  else if(specific==="mask"){
    stage=maskStep;
    if(toothDone&&bear.test(q))stage="tooth/redLight";
    else if(has("tooth")&&bear.test(q)&&!mask.test(q))stage="tooth/tooth";
  }
  else if(specific==="stars"){
    if((elements.test(q)||landscape.test(q)||besideMap.test(q))&&!aligned&&!has("dials"))stage=dialStep;
    else if(toothDone||has("tooth")||has("word")||has("letters"))stage=starStep;
    else if(greek.test(q)&&letters.test(q)||/alphabet|алфавит/u.test(q))stage="knife/alphabet";
    else if(stars.test(q)||skyMap.test(q))stage=skyStep;
    else stage=starStep;
  }

  else if(gate.test(q)&&!passed)stage=has("boards")?"grid/passage":"grid/boards";
  else if(/tisch|table|стол/u.test(q))stage="ritual-table/places";
  else if(/buch|book|книг/u.test(q)&&!branch)stage="book/book";
  else if(branch&&!finished[branch]){
    stage=steps[branch];
    // Keep a later conversation topic on a vague follow-up, without claiming
    // that the previous hint itself was completed.
    if(branch==="stars"&&stage.startsWith("elements/")&&last?.puzzle==="knife")
      stage=last.coach?.stage??"knife/stars";
    if(branch==="stars"&&last?.puzzle==="tooth"&&!has("tooth")&&!toothDone)stage=maskStep;
  }
  else if(passed||branch){
    const next=["mask","cup","stars"].find(k=>!finished[k]);
    stage=next?steps[next]:"ritual-table/places";
  }else if(last?.puzzle==="grid")stage=has("boards")?"grid/passage":"grid/boards";
  else stage="grid/locate";
  if(!last&&!passed&&gate.test(q)&&!/neben|рядом|next to/u.test(q))stage="grid/locate";

  if(clarifyStage)stage=clarifyStage;
  if(book.topicOverride&&!stage.startsWith(book.topicOverride+"/")){
    // Operator-selected branches keep their own progress.
    stage=[cupStep,maskStep,starStep].find(s=>s.startsWith(book.topicOverride+"/"));
    if(!stage)return null;
  }
  if(!Object.hasOwn(input.options,stage))return null;
  const card=book.cards.find(c=>c.id===stage.split("/")[0]);
  const lang=book.language;
  // Older cards lack the separate Greek-to-Latin translation step.
  const expanded=card.id==="knife"&&card.guide?.length===6;
  const index=stage==="knife/alphabet"?(expanded?3:undefined):
    expanded&&["knife/word","knife/cryptex"].includes(stage)?guide[stage]+1:guide[stage];
  const hint=card.guide?.[index]?.hint?.[lang];
  const sensor=card.sensorHints?.[0]?.levels?.[lang];
  const level=card.levels?.[lang];
  const observation=pattern=>card.observations?.find(o=>pattern.test(o.next?.de??""))?.next?.[lang];
  const special={
    "grid/locate":level?.[0],"ankh/base":sensor?.[0],"cup/potion":sensor?.[0],
    "cup/balance":observation(/eine Zutat auf eine Schale/iu),
    "cup/digits":observation(/erste Ziffer/iu),"cup/box":card.guideEnd?.[lang],
    "tiles/chest":sensor?.[1],"tooth/redLight":sensor?.[0],
    "lid/exit":card.observations?.find(o=>o.clues?.includes("взяли ключ"))?.next?.[lang]
  };
  const alternative={
    "book/book":level?.[2],"ankh/bear":level?.[1],"ankh/base":sensor?.[1],"ankh/cord":level?.[2],
    "cup/mortar":level?.[1],"cup/potion":observation(/im Kessel lesen/iu),
    "tooth/redLight":card.guideEnd?.[lang],
    "tiles/chest":sensor?.[0],"tiles/collect":observation(/übrigen im Raum/iu),
    "ritual-table/places":card.guide?.[1]?.hint?.[lang]
  };
  const preferred=clarifyStage==="book/book"?level?.[2]:stage==="ankh/bear"&&!missingTooth&&last?.puzzle!=="ankh"?level?.[0]:null;
  // The general bear card gets less specific after the cord clue is used.
  // Only offer the deeper observation when the room card confirms this layout.
  const inside=stage==="ankh/bear"&&last?.puzzle==="ankh"&&/в глубине пасти.*шнур/iu.test(card.scene)
    &&/в горле.*зуб/iu.test(card.scene)?[
      {de:"Tastet hinten im Maul nach der Schnur.",ru:"Нащупайте шнур в глубине пасти.",en:"Feel for the cord at the back of the mouth."},
      {de:"Hinten im Maul ist ein Loch. Tastet dort nach der Schnur.",ru:"В глубине пасти есть отверстие. Нащупайте там шнур.",en:"Find the hole at the back of the mouth. Feel inside for the cord."}
    ].map(row=>row[lang]):[];
  const options=[...inside,preferred,special[stage],hint,alternative[stage]].filter(s=>s&&fitsStage(stage,s));
  const previous=dialogue.findLast(t=>t.role==="krampus"&&t.puzzle===card.id);
  const fallback=options.find(s=>!dialogue.some(t=>t.role==="krampus"&&t.text===s))
    ??options.find(s=>s!==previous?.text)??options[0];
  if(!fallback)return null;
  const source=book.topicOverride?"оператор":all||values.tableTop===1||aligned&&stage==="knife/stars"||stage==="cup/potion"&&values.mortar===1||
    stage==="crystal/mask"&&acquired(4)||stage==="tiles/spell"&&actions.includes("activatedMask")||
    stage==="ankh/base"&&actions.includes("pulledRope")||stage==="tiles/chest"&&collected||
    stage==="tooth/redLight"&&toothDone?"датчик":missingTooth||specific?"слова команды":last?"история":"начало игры";
  const problems={
    "grid/locate":"Найти решётку.","grid/boards":"Найти подвижные дощечки.","grid/passage":"Проверить порядок движений.",
    "ankh/bear":"Осмотреть пасть медведя.","ankh/cord":"Проверить шнур.","ankh/base":"Проверить основание медведя.",
    "crystal/mask":"Сопоставить анкх со знаком на маске.","tiles/spell":"Найти слова маски в книге.",
    "tiles/collect":"Собрать кубики.","tiles/pattern":"Сверить расположение кубиков.","tiles/chest":"Проверить сундук.",
    "cup/mortar":"Вставить ступу в ступицу.","cup/potion":"Прочитать название зелья.",
    "cup/recipe":"Найти рецепт.","cup/balance":"Разобраться с весами.","cup/digits":"Выбрать цифру каждого веса.",
    "cup/order":"Проверить порядок ингредиентов.","cup/box":"Проверить замок шкатулки.",
    "elements/landscape":"Найти пейзаж в клетке рядом со звёздной картой.","elements/dials":"Сопоставить римские цифры на пейзаже со стихиями на часах.",
    "knife/stars":"Найти звёздную карту в клетке.","knife/map":"Найти крупные звёзды с потолка на карте.",
    "knife/symbols":"Прочитать греческие буквы на карте.","knife/alphabet":"Перевести греческие буквы в латинские по алфавиту в книге.",
    "knife/word":"Составить слово из букв.","tooth/tooth":"Найти место для зуба.","tooth/redLight":"Проверить ножку стола."
  };
  const problem=missingTooth&&!has("tooth")&&stage==="ankh/bear"?"В пасти не хватает зуба. Находка зуба не подтверждена. Ищем шнур.":problems[stage]??card.name??stage;
  const done=stage==="knife/alphabet"&&has("greek")?"У команды есть греческие буквы.":
    stage==="knife/stars"&&aligned?"Все четыре часа выставлены.":
    stage==="elements/dials"&&has("landscape")?"Команда нашла пейзаж.":
    has("recipe")&&stage.startsWith("cup/")?"Рецепт уже найден.":
    stage==="tiles/spell"&&actions.includes("activatedMask")?"Маска уже сработала.":
    acquired(4)&&stage==="crystal/mask"?"Место анкха уже срабатывало.":
    stage==="ankh/base"?"За шнур уже тянули.":has("passed")?"Команда прошла решётку.":"Нет подтверждения следующего действия.";
  return {stage,source,problem,done,
    text:{[lang]:fallback}};
}
