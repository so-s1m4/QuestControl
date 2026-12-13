import {passedGate} from "./krampus-route.js";
import {followupIntent,adaptHint,dialectFollowup} from "./krampus-followup.js";
import {coach} from "./krampus-coach.js";
import {lunaChoice,writeLunaHint} from "./krampus-luna.js";
import {ankhWasPlaced,tileHint,tileStage} from "./krampus-tile-progress.js";
import {continuedHint,conversationalReply,dialogueState,gridStep,liveDialogue} from "./krampus-conversation.js";
import {guideReply,interpretGuide,legacyGuide} from "./krampus-guide.js";
import voiceProfile from "./krampus-voice.json" with {type:"json"};
import {sturmPCM} from "./krampus-sturm.js";
import { access, readFile } from "node:fs/promises";
import {tableItems,tableReading,tableReadingKey,tableAdvice,tableReport,reportedTableHint} from "./krampus-table.js";
import {sensorValue,matchingRule,hintReading,sensorEvidence,ropeDisagreement} from "./krampus-sensor-hints.js";
import {observeKrampus} from "./krampus-progress.js";
import {conversationIntent,matchingTranscript,inferTopic,isFollowUp,nextObservationHint} from "./krampus-dialogue.js";
import crypto from "node:crypto";
import { z } from "zod";

const digest=value=>crypto.createHash("sha256").update(value).digest("hex");
const fail=(message,status=409)=>{throw Object.assign(new Error(message),{status});};
const id=z.string().uuid();
const phrase=z.string().trim().min(1).max(350);
const levels=z.array(phrase).length(3);
const translated=z.object({ru:phrase,de:phrase,en:phrase.optional()});
const cards=z.array(z.object({
  id:z.string().regex(/^[a-z0-9_-]{1,60}$/),name:phrase,signs:phrase,facts:phrase,difficulty:phrase,
  tileHints:z.array(translated).length(6).optional(),guideEnd:translated.optional(),guide:z.array(z.object({done:translated,ask:translated,hint:translated})).min(1).max(16).optional(),
  scene:z.string().max(2500).optional(),spoilers:z.string().max(1200).optional(),placementHint:translated.optional(),
  sensorHints:z.array(z.object({when:z.array(z.tuple([z.string().max(40),z.union([z.number(),z.string().max(20)])])).min(1).max(10),reason:phrase,levels:z.object({ru:levels,de:levels,en:levels.optional()})})).max(32).optional(),
  sensor:z.object({key:z.string().regex(/^[A-Za-z0-9_]{1,60}$/),value:z.union([z.number(),z.boolean(),z.string().max(80)])}).optional(),
  observations:z.array(z.object({clues:z.array(phrase).min(1).max(40),hintLevel:z.number().int().min(0).max(2).optional(),
    fallbackOnly:z.boolean().optional(),contextOnly:z.boolean().optional(),ask:translated.optional(),replies:z.array(phrase).max(30).optional(),next:translated.optional(),follow:translated.optional(),afterSensor:z.array(z.string().max(40)).max(10).optional()})).max(30).optional(),
  keywords:z.array(phrase).max(30),levels:z.object({ru:levels,de:levels,en:levels.optional()}),
  recordings:z.object({ru:z.array(id.nullable()).length(3),de:z.array(id.nullable()).length(3),en:z.array(id.nullable()).length(3).optional()}).optional()
})).max(80).refine(rows=>new Set(rows.map(r=>r.id)).size===rows.length);
const urgent=/stop the game|end the game|let (?:me|us) out|cannot breathe|can.t breathe|medical emergency|ambulance|injured|panic attack|помощь человеку|останов|прекрат|стоп|stop|abbrechen|aufhören|hilfe holen|notfall|verletz|нехорошо|мне плохо|плохо мне|выпустите|выход из игры|rauslassen|задыха|не мо(?:гу|жем) дышать|keine luft|nicht atmen|panik|rettungsdienst|sanitäter|krankenwagen|spiel beenden|spiel verlassen/i;
export function classify(text,book=[]){
  text=matchingTranscript(text);
  if(/(?:i|ich|wir|mir) (?:will|wollen|wolln|möcht[e]?|möchten) (?:jetzt )?(?:aus (?:dem|m) (?:spiel|raum) (?:raus|aussi)|(?:raus|aussi) aus (?:dem|m) (?:spiel|raum))|(?:hört['’]?s|hört) (?:bitte )?auf.{0,30}(?:spiel|raus|aussi)|bitte hört['’]?s auf(?:[.! ]*$|[,!])/iu.test(text))return "help";
  if(personInjury(text))return "help";
  if(urgent.test(text))return "help";
  const help=/help me|help us|need help|^help[!. ]*$|помогите|hilfe[ !.]*$|нужна помощь|brauche.{0,8} hilfe/i.test(text);
  if(help&&!ordinaryHelp(text,book))return "help";
  if(/not working|doesn.t work|does not work|broken|jammed|nothing happens|won.t (?:respond|move)|не (?:работает|говорит|срабатывает)|сломал|сломан|неисправ|молчит|заклинило|заело|ничего не происходит|не (?:реагирует|отвечает)|не загора|kein(?:en)? (?:ton|laut)|reagiert nicht|nichts passiert|passiert (?:gar )?nichts|klemmt|stumm|kaputt|defekt|funktioniert (?:gar )?nicht|spricht nicht|sagt (?:gar )?nichts/i.test(text))return "fault";
  if(help)return "help";
  return text.trim().split(/\s+/).length<2?"unclear":"question";
}
const {clarification}=voiceProfile;
const normalize=text=>text.toLowerCase().replaceAll("ё","е").replaceAll("ß","ss").trim();
const tokens=text=>normalize(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
function personInjury(text){
  // An injury described on a player must not activate the bear-mouth clue.
  if(!/горл|глотк|rachen|hals|throat/iu.test(text))return false;
  if(/кров|рана|ранен|blutet|verletzung|bleed|wound/iu.test(text))return true;
  const hole=/дыр|отверсти|loch|öffnung|hole|opening/iu.test(text);
  return hole && /у меня в горле|в мо[её]м горле|у (?:меня|игрока|человека|друга|подруги|реб[её]нка)\s+(?:дыр\S*|отверсти\S*)\s+(?:в\s+)?горл|(?:my|a player's|my friend's) throat|meinem (?:hals|rachen)|(?:hals|rachen) (?:eines spielers|meines freundes)/iu.test(text);
}
function clueStrength(clue,words){
  const parts=tokens(clue);
  return parts.every(part=>words.some(word=>word.startsWith(part)))?parts.length:0;
}
function observations(card,words){
  return (card.observations||[]).filter(row=>row.clues.some(clue=>clueStrength(clue,words)>0));
}
function reportedObservations(card,question){
  // Questions, conditional and negated actions do not establish completion.
  return matchingTranscript(question).split(/[,;.!?]|\s+(?:aber|but|но)\s+|\s+und\s+(?=(?:(?:wir|ich|i|mir)\s+)?(?:wissen|weiß|versteh|kenn|komm))/iu).flatMap(clause=>{
    const words=tokens(clause);
    if(words.some(w=>["not","never","if","should","could","would","haven","didn","не","нет","если","бы","надо","можно","nicht","kein","keine","wenn","sollen","soll","würden","falls","ob","ли","хотим","собираемся"].includes(w))||
       /^(?:а )?(?:did we|have we|what if|что если|разве|haben wir|habt ihr)\s/iu.test(clause.trim()))return [];
    return observations(card,words);
  });
}
const observedLevel=rows=>Math.max(0,...rows.map(row=>row.hintLevel??0));
function questionTopic(text,book){
  const words=tokens(text);
  const direct=book.filter(card=>observations(card,words).some(row=>!row.contextOnly&&!row.fallbackOnly)||[...card.keywords,...card.name.split("·")].some(term=>{
    const key=normalize(term);
    if(key==="buch")return words.some(word=>/^buch(?:es|s|seit\w*|deckel)?$/u.test(word));
    return key && (key.includes(" ")?normalize(text).includes(key):words.some(word=>word.startsWith(key)));
  }));
  return direct.length?direct:book.filter(card=>observations(card,words).some(row=>row.fallbackOnly&&!row.contextOnly));
}
// Two independent terms in a graded scene description can support a tentative
// first hint. Never infer a completed action from uncertain audio.
function tentativeScene(text,cards){
  const words=tokens(matchingTranscript(text));
  const singleGrid=questionTopic(matchingTranscript(text),cards);
  if(singleGrid.length===1&&singleGrid[0].id==="grid"&&words.some(w=>w==="gitter")&&
     words.some(w=>["angstanden","anstanden","fest","stecken"].includes(w))&&
     words.some(w=>["daraus","raus","heraus","aussi"].includes(w))&&
     !words.some(w=>["nicht","kein","keine","ohne"].includes(w)))return singleGrid[0];
  const candidates=cards.filter(card=>card.observations?.some(row=>
    !row.contextOnly&&!row.next&&row.hintLevel===1&&row.clues.some(clue=>clueStrength(clue,words)>=2)));
  return candidates.length===1?candidates[0]:null;
}
// A clipped Austrian "Sternderl" can sound like "Stendel". Only interpret
// it as stars when the same clause places them overhead and no other puzzle
// is named. Leave the transcript intact for players and operators.
function clippedStar(words){
  return words.some(w=>/^ster?nd[ea]?r?ln?$/u.test(w))||
    words.includes("stände")&&words.some(w=>["lauter","viele"].includes(w));
}
export function heardCeilingStars(text,cards){
  if(!clippedStar(tokens(text)))return null;
  if(questionTopic(text,cards).some(c=>c.id!=="knife"))return null;
  const overhead=text.split(/[,;.!?]/u).some(clause=>{
    const terms=tokens(clause);
    return terms.some(w=>["oben","decke","deckenhimmel"].includes(w))&&
      clippedStar(terms)&&
      !terms.some(w=>/^(?:nicht|kein(?:e|en|er|es)?|ohne)$/u.test(w));
  });
  return overhead?cards.find(c=>c.id==="knife"):null;
}
function selectTopic(matches,question){
  if(matches.length>1){
    if(tokens(question).some(w=>["или","oder","or"].includes(w)))return;
    const words=tokens(question);
    const ranked=matches.map(card=>({card,strength:Math.max(0,...(card.observations??[])
      .filter(row=>!row.contextOnly).flatMap(row=>row.clues.map(clue=>clueStrength(clue,words))))})).sort((a,b)=>b.strength-a.strength);
    if(ranked[0].strength>=2&&ranked[0].strength>ranked[1].strength)return ranked[0].card;
  }
  const specific=matches.filter(m=>m.id!=="ritual-table");
  const maskQuestion=specific.some(m=>m.id==="crystal")&&specific.every(m=>["ankh","crystal"].includes(m.id))&&/маск|mask/iu.test(question);
  if(specific.some(m=>m.id==="tooth")&&specific.every(m=>["ankh","tooth"].includes(m.id)))return specific.find(m=>m.id==="tooth");
  else if(maskQuestion)return specific.find(m=>m.id==="crystal");
  else if(specific.length===1)return specific[0];
  else if(matches.length===1)return matches[0];
}
function continuesObservedStep(card,preceding,question,mentioned){
  if(!card||!reportedObservations(card,preceding).some(row=>row.next||row.hintLevel))return false;
  const words=tokens(question);
  const names=mentioned.flatMap(c=>c.keywords).map(normalize);
  // A shared prop such as "Runen" also appears in the mask card. Keep the concrete
  // step the players just identified when they ask how to use that same prop.
  const shared=words.filter(word=>word.length>=3&&names.some(name=>word.startsWith(name)));
  return card.observations?.some(row=>!row.contextOnly&&row.clues.some(clue=>
    tokens(clue).some(term=>term.length>=3&&shared.some(word=>word.startsWith(term)))));
}
function gridObservationLevel(card,text){
  if(card?.id!=="grid")return 0;
  return /\b(?:sehe?|sehen) (?:nur (?:ein|das) gitter|(?:ein|das) gitter und sonst nichts)\b/iu.test(matchingTranscript(text))?1:0;
}
const afterGate={
  de:"Ihr seid also schon durch. Was ist euch auf der anderen Seite aufgefallen?",
  en:"So you’re already through. What caught your eye on the other side?",
  ru:"Вы уже прошли. Что привлекло ваше внимание по ту сторону?"
};
const starQuestion={de:"Meint ihr den Stern am Tisch oder die Sterne über euch?",en:"Do you mean the star on the table or the stars overhead?",ru:"Вы про звезду на столе или про звёзды над головой?"};
const chooseObject={
  de:"Wählt einen Gegenstand, den ihr zuletzt untersucht habt. Was habt ihr damit gemacht, und was hat sich dabei verändert?",
  en:"Pick one object you just examined. What did you do with it, and what changed?",
  ru:"Выберите один предмет, который вы уже осмотрели. Что вы с ним сделали и что изменилось?"
};
const askOperator={
  de:"Die Spielleitung hört mit. Sagt ihr kurz, wobei ihr gerade feststeckt.",
  en:"Tell the operator where you are stuck so they can help you directly.",
  ru:"Скажите оператору, на чём вы застряли, чтобы он мог помочь вам напрямую."
};

// These cards have standalone opening clues; the others require a prior discovery.
function suggestStartingPoint(book,turns,passed){
  const events=new Set(book.evidence?.events?.map(event=>event.action));
  const blocked=new Set();
  if(passed||turns.some(t=>t.role==="player"&&passedGate(t.text)))blocked.add("grid");
  if(events.has("pulledRope")||events.has("activatedMask"))blocked.add("ankh");
  const readings=book.evidence?.fresh?book.evidence.readings:[];
  for(const [i,item] of tableItems.entries()){
    if(readings?.some(r=>r.key==="table"+i&&r.value===0))blocked.add(item.card);
  }
  if(tableItems.every((_,i)=>readings?.some(r=>r.key==="table"+i&&r.value===0)))blocked.add("ritual-table");
  if(readings?.some(r=>r.key==="mortar"&&r.value===1))blocked.add("cup");
  if([1,2,3,4].every(n=>readings?.some(r=>r.key==="plate"+n+"Home"&&r.value===1)))blocked.add("elements");
  const order=["grid","ankh","cup","knife","elements","ritual-table"];
  const options=order.filter(id=>!blocked.has(id)).map(id=>book.cards.find(c=>c.id===id))
    .filter(card=>card?.levels?.[book.language]?.[0]);
  const played=turns.filter(t=>t.role==="krampus").map(t=>t.puzzle);
  const card=options.find(c=>!played.includes(c.id))??options.find(c=>c.id!==played.at(-1))??options[0];
  if(card)return {card,suggested:true,reason:"Тема вопроса неясна. Крампус предлагает начать с этой загадки."};
}

export async function resolveTopic(text,book,previous){
  const lastPuzzle=previous?.puzzle??book.dialogue?.findLast(t=>t.role==="krampus")?.puzzle;
  const words=tokens(text).join(" ");
  const hasLetters=/(?:habe[n]? (?:die |schon |schon die )*buchstaben|have (?:the |some |already |got )*letters|(?:есть|нашли|получили) буквы|буквы (?:уже )?есть)/u.test(words);
  const missingWord=/(?:wo .*wort .*find|wort hab(?:e|en) .*nicht|welches wort|where .*word|what word|no word|где .*слово|какое слово|слова нет)/u.test(words);
  if(!book.topicOverride&&hasLetters&&missingWord){
    const knife=book.cards.find(c=>c.id==="knife");
    const step=knife?.guide?.findIndex(g=>g.done?.de==="Wir haben aus den Buchstaben ein Wort gebildet");
    if(step>=0)return {card:knife,decision:{lunaStep:step},reason:"Команда уже нашла буквы и спрашивает, как получить слово."};
  }
  const asksNext=/^(?:ну |и |а |und |and )?(?:что дальше|что теперь|что нам делать дальше|как дальше|was jetzt|was nun|wie geht(?: es| s)? weiter|was mach(?:en wir| ma) jetzt|what(?: s| is)? next|what do we do next)$/u.test(tokens(text).join(" "));
  if(asksNext&&!book.topicOverride&&book.automatic!==false&&(!lastPuzzle||["ankh","crystal","tiles"].includes(lastPuzzle))){
    const events=book.evidence?.events??[];
    if(events.some(e=>e.action==="activatedMask")&&!events.some(e=>e.action==="reachedTileThreshold")){
      const tiles=book.cards.find(c=>c.id==="tiles"&&c.tileHints);
      if(tiles)return {card:tiles,reason:"Маска уже сработала в этой игре. Продолжаем по её словам и книге."};
    }
  }
  const result=await matchTopic(text,book,previous);
  if(book.topicOverride)return result;
  const turns=book.dialogue??[];
  const lastHint=turns.findLast(t=>t.role==="krampus")?.text??previous?.asked;
  const gridTurn=turns.findLastIndex(t=>t.role==="krampus"&&t.puzzle);
  const gridWasLast=gridTurn>=0?turns[gridTurn].puzzle==="grid":previous?.puzzle==="grid"||book.puzzle==="grid";
  const passed=gridWasLast&&(passedGate(text)||turns.slice(gridTurn+1).some(t=>t.role==="player"&&passedGate(t.text)));
  if(result.card&&!(passed&&result.card.id==="grid"&&!questionTopic(text,book.cards).some(c=>c.id==="grid")))return result;
  if(book.writer==="luna"){
    const suggestion=suggestStartingPoint(book,turns,passed||passedGate(text));
    if(suggestion)return suggestion;
  }
  if(result.prompt&&result.prompt!==afterGate&&result.prompt!==clarification)return result;
  if(Object.values(chooseObject).includes(lastHint)||Object.values(askOperator).includes(lastHint))
    return {prompt:askOperator,reason:"Тему не удалось уточнить. Оператор может ответить сам."};
  if(Object.values(clarification).includes(lastHint)||Object.values(afterGate).includes(lastHint)){
    const wantsDirection=/(?:was (?:soll ich|sollen wir|mach ma|machen wir)|what (?:should|can|do) (?:we|i)|что (?:нам |мне )?(?:делать|попробовать))/iu.test(text);
    const bear=book.cards.find(card=>card.id==="ankh");
    const alreadyDiscussed=turns.some(t=>t.puzzle==="ankh"||/(?:bär|bear|медвед|вер[её]в|schnur|ankh|анкх)/iu.test(t.text));
    const alreadyTriggered=book.evidence?.events?.some(e=>["pulledRope","activatedMask"].includes(e.action))
      ||book.evidence?.readings?.some(r=>r.key==="table4"&&r.value===0);
    if(passed&&wantsDirection&&bear&&!alreadyDiscussed&&!alreadyTriggered)
      return {card:bear,reason:"Команда прошла решётку и просит направление. Предлагаем начать с медведя."};
    return {prompt:chooseObject,reason:passed?"Команда уже прошла решётку. Уточняем действие с одним предметом.":"Общий вопрос уже звучал. Просим описать действие с одним предметом."};
  }
  if(passed)return {prompt:afterGate,reason:"Команда сообщила, что прошла решётку."};
  return result;
}
async function matchTopic(text,book,previous){
  const request=tokens(text).join(" ").replace(/^(?:(?:hallo|hey|hello|hi|привет|здравствуйте|bitte|please|пожалуйста) )+/u,"").replace(/ (?:bitte|please|пожалуйста)$/u,"");
  const generic=/^(?:(?:wie )?(?:wir brauchen|brauchen wir|ich brauche|wir hätten gern|können wir|mir brauchen|mia brauchn) (?:einen |an |a )?(?:tipp|hinweis|hilfe)(?: bekommen)?|(?:we need|i need|can we get|could we have) (?:a )?(?:hint|clue)|(?:нам нужна|мне нужна|можно|дайте)(?: нам)? подсказк[ау]|подсказка|ein tipp|a hint)$/u.test(request);
  if(generic&&!previous?.puzzle&&!book.topicOverride&&!(book.automatic===false&&book.puzzle)){
    return {prompt:{de:"Bei welchem Rätsel braucht ihr einen Tipp? Beschreibt kurz, was ihr vor euch seht.",ru:"С какой загадкой помочь? Опишите, что вы видите перед собой.",en:"Which puzzle do you need a hint for? Tell me what you see in front of you."},reason:"Команда попросила подсказку без описания загадки."};
  }
  const luna=await lunaChoice(text,book,previous);
  if(luna){
    const card=book.cards.find(c=>c.id===luna.id);
    return {card,decision:{lunaStep:luna.step},reason:"Luna сопоставила реплику с карточками загадок и ходом этой игры."};
  }
  const intent=book.writer==="luna"||book.conversation_enabled===false?{}:await conversationIntent(text,{dialogue:book.dialogue??[],book:book.cards,sensors:book.evidence??null,
    operator:{puzzle:book.topicOverride??(book.automatic===false?book.puzzle:null),level:previous?.level??null},language:book.language});
  text=matchingTranscript(text);
  const clauses=text.trim().split(/[.!?;]+|,\s*(?=(?:aber|а теперь|but now)\s)/iu).map(s=>s.trim()).filter(Boolean);
  const last=clauses.at(-1)||text;
  let focused=text;
  if(clauses.length>1&&/^(?:(?:aber|und|а|and|but)\s+)?(?:was|wie|wo|welch\w*|what|how|where|что|как|где)\s/iu.test(last)){
    const mentioned=questionTopic(last,book.cards);
    if(mentioned.length){
      const step=selectTopic(questionTopic(text,book.cards),text);
      const asksHow=/^(?:wie|how|как)\s/iu.test(last);
      if(!asksHow||!continuesObservedStep(step,clauses.slice(0,-1).join(". "),last,mentioned))focused=last;
    }
  }
  const stars=/\b(?:stern|star)s?\b|звезд[ауые]|звёзд[ауые]/iu;
  if(stars.test(focused)&&!/(?:decke|oben|himmel|karte|tisch|buch|overhead|above|ceiling|map|table|book|потол|стол|книг|карт)/iu.test(focused)&&!previous?.puzzle){
    return {prompt:starQuestion};
  }
  if(Object.values(starQuestion).includes(previous?.asked)){
    const place=normalize(focused).replace(/[.!?]/gu,"").trim();
    const target=/^(?:на столе|на столешнице|am tisch|auf dem tisch|on the table)$/u.test(place)?"book":
      /^(?:на потолке|над головой|an der decke|oben|über uns|overhead|on the ceiling)$/u.test(place)?"knife":null;
    const card=target&&book.cards.find(c=>c.id===target);
    if(card)return {card,reason:"Команда уточнила, где видит звезду."};
  }
  const words=tokens(focused);
  const inventory=tableReport(focused,previous?.puzzle);
  const table=inventory&&book.cards.find(c=>c.id==="ritual-table");
  if(table)return {card:table,inventory,reason:"Команда перечислила предметы на столе."};
  if(previous?.asked&&!/[?]/u.test(focused)&&!words.some(w=>["не","нет","not","no","nicht","kein","keine","или","oder","or"].includes(w))){
    const choices=book.cards.flatMap(card=>(card.observations??[]).filter(row=>row.contextOnly&&row.ask&&
      Object.values(row.ask).includes(previous.asked)&&words.some(w=>row.replies?.some(clue=>w.startsWith(normalize(clue))))).map(row=>({card,row})));
    if(choices.length===1)return {...choices[0],reason:"Команда ответила на предыдущий уточняющий вопрос."};
  }
  const direct=book.cards.flatMap(card=>(card.guide??[]).flatMap((step,i)=>
    Object.values(step.done).some(t=>normalize(t)===normalize(focused.replace(/[.!]+$/u,"")))?[{card,decision:{done:i}}]:[]));
  if(direct.length===1)return direct[0];
  const lastCard=book.cards.find(c=>c.id===previous?.puzzle);
  const memory=previous?.guide_memory;
  const matches=questionTopic(focused,book.cards);
  if((lastCard?.id==="grid"||book.puzzle==="grid"||matches.some(c=>c.id==="grid"))&&passedGate(text)){
    const next=matches.filter(c=>c.id!=="grid");
    if(next.length===1)return {card:next[0],reason:"Команда прошла решётку и описала следующую загадку."};
    return {prompt:afterGate,reason:"Команда сообщила, что уже по другую сторону решётки."};
  }
  if(matches.length===1 && reportedObservations(matches[0],focused).some(row=>row.fallbackOnly)){
    return {card:matches[0],reason:"Команда описала стрелку и деталь, которую можно сдвинуть."};
  }
  if(book.writer!=="luna"&&memory&&lastCard?.guide?.length){
    if(!matches.length||matches.every(c=>c.id===lastCard.id)){
      const decision=await interpretGuide(focused,lastCard,memory,previous.table_reading??null);
      if(decision)return {card:lastCard,followUp:!Number.isInteger(decision.done),decision};
    }
  }
  if(matches.length){
    const selected=selectTopic(matches,focused);
    return {card:selected??(matches.length>1&&!words.some(w=>["или","oder","or"].includes(w))?matches.find(c=>c.id===previous?.puzzle):undefined)};
  }
  if(/\b(?:erst|gerade|grad|eben) (?:angefangen|begonnen|gestartet)\b/iu.test(text)
    && /\b(?:ins?|in (?:den|einen|das|die)) (?:andere[nms]?|nächste[nms]?) (?:zimmer|raum|räume)\b/iu.test(text)
    && /\b(?:gehen|kommen|komme|gelangen|gelange|weiter)\b/iu.test(text)){
    const card=book.cards.find(c=>c.id==="grid");
    if(card)return {card,reason:"Команда только начала игру и ищет проход в следующую комнату."};
  }
  const contextual=book.cards.filter(card=>observations(card,words).some(row=>row.contextOnly));
  if(contextual.length){
    const card=contextual.find(c=>c.id===(previous?.puzzle??book.puzzle));
    if(card)return {card,reason:"Короткая реплика относится к текущей теме разговора."};
    const anchor=contextual[0];
    const row=observations(anchor,words).find(row=>row.contextOnly&&row.ask);
    return {prompt:row?.ask??clarification,anchor,row};
  }
  if(lastCard?.id==="grid"&&gridStep(lastCard,text,previous,book.language))return {card:lastCard,followUp:true};
  if(conversationalReply(text))return {card:book.cards.find(card=>card.id===previous?.puzzle),followUp:true,reason:"Команда продолжила предыдущий вопрос."};
  if(previous?.puzzle&&previous.puzzle===intent.puzzle&&["stuck","done","reply"].includes(intent.intent)){
    const card=book.cards.find(c=>c.id===previous.puzzle);
    if(card)return {card,followUp:true,reason:"Реплика продолжает последнюю выданную подсказку."};
  }
  if(tokens(text).length>=3){
    const inferred=await inferTopic(focused,book.cards,book.cards.find(card=>card.id===previous?.puzzle));
    if(inferred)return inferred;
    if(intent.intent==="revisit"){
      const card=book.cards.find(c=>c.id===intent.puzzle);
      if(card)return {card,reason:"Описание совпало с ранее обсуждавшейся загадкой в этой игре."};
    }
  }
  return {};
}
function ordinaryHelp(text,book=[]){
  if(/^(?:hilfe|help|помогите)[!. ]*$/iu.test(text.trim()))return false;
  if(urgent.test(text)||personInjury(text))return false;
  text=text.trim().replace(/^(?:hallo|hey|привет|здравствуйте)[\s,.!]+/iu,"").replace(/(?:[, ]+пожалуйста|[, ]+bitte)[.!? ]*$/iu,"").replace(/^(?:пожалуйста|bitte)[, ]+/iu,"");
  if(/^(?:(?:we|i) need help|help (?:us|me)) (?:with|finding) /i.test(text))return true;
  const followup=text.match(/^(?:wir brauchen hilfe|ich brauche hilfe|нам нужна помощь|помогите(?: нам)?)[\s,.:;!?–—-]+((?:wie|was|wo|welch\w*|wir|ich|как|что|где|мы|я)\s+.+)$/iu);
  if(followup&&questionTopic(followup[1],book).length)return true;
  return /^(?:(?:нам |мне )?нужна помощь|помогите(?: нам| мне)?|(?:wir brauchen |ich brauche )?hilfe)[.!? ]*$/iu.test(text.trim())
    || /^(?:помогите (?:нам |мне )?с |(?:нам |мне )?нужна помощь с |(?:wir brauchen |ich brauche )?hilfe (?:bei|mit) )/iu.test(text.trim());
}
const radioVoice=z.enum(["sturm","winter","frost"]);
const audioKey=(text,language,voice,recording)=>{
  const revision=voice==="sturm"?voiceProfile.sturmVersion:voiceProfile.version;
  return digest(JSON.stringify([text,language,voice,recording?"espeak-winter-1":revision,recording||null]));
};
const phraseFile=key=>new URL("./krampus-phrases/"+key+".mp3",import.meta.url);
const root="/rooms/:id/krampus-radio";
const live=`FROM krampus_radio_draft d JOIN sessions s ON s.id=d.session_id AND s.room_id=d.room_id
 JOIN rooms r ON r.id=s.room_id AND r.location_id=d.location_id
 JOIN krampus_radio_location l ON l.location_id=r.location_id AND l.enabled
 JOIN krampus_radio_state t ON t.session_id=s.id AND t.epoch=d.epoch AND ((d.question_key IS NULL AND t.puzzle=d.puzzle) OR d.question_key::text=(t.question->>'key'))
 JOIN krampus_radio_book b ON b.game_id=s.game_id AND b.revision=d.revision
 WHERE d.id=$1 AND s.status='RUNNING' AND d.expires>now()`;
export function registerRadio({app,db,auth,permit,allowedRoom,agentDownloadAuth,roomAgentRequest,io,verifyOperator,radioSecret=crypto.randomBytes(32),synthesizeSturm=sturmPCM}){
  const sign=value=>crypto.createHmac("sha256",radioSecret).update(value).digest("hex");
  async function demoHistory(book,id){
    if(!id||!z.string().uuid().safeParse(id).success)return {turns:[]};
    const {rows}=await db.query(`WITH RECURSIVE chain AS (
      SELECT * FROM krampus_demo_turn WHERE id=$1 AND game_id=$2
      UNION ALL SELECT p.* FROM krampus_demo_turn p JOIN chain c ON p.id=c.parent AND p.conversation=c.conversation
    ) SELECT id,conversation,turn,state,created_at FROM chain ORDER BY created_at,id`,[id,book.game_id]);
    const last=rows.at(-1);
    return {parent:last?.id,conversation:last?.conversation,state:last?.state,started:rows[0]?.created_at,turns:rows.flatMap(row=>row.turn.map(t=>({...t,at:row.created_at})))};
  }
  let nextDemoCleanup=0;
  async function recordDemo(book,history,text,language,answer,state){
    if(Date.now()>nextDemoCleanup){
      nextDemoCleanup=Date.now()+3600000;
      await db.query("DELETE FROM krampus_demo_turn WHERE conversation IN (SELECT conversation FROM krampus_demo_turn GROUP BY conversation HAVING max(created_at)<now()-interval '7 days')");
    }
    const events=[{role:"player",text,original:text,language}];
    if(answer)events.push({role:"krampus",text:answer,language,audioKey:audioKey(answer,language,book.voice,null),puzzle:state?.puzzle,level:state?.level,coach:state?.coach});
    const result=await one(`INSERT INTO krampus_demo_turn(conversation,parent,game_id,turn,state)
      VALUES($1,$2,$3,$4,$5) RETURNING id`,[history.conversation??crypto.randomUUID(),history.parent??null,book.game_id,JSON.stringify(events),state??null]);
    return result.id;
  }
  const one=async(sql,args)=>(await db.query(sql,args)).rows[0];
  const wrap=fn=>async(req,res)=>{try{await fn(req,res);}catch(e){
    if(!e.status&&!e.issues)console.error("Krampus radio:",e.message);
    res.status(e.status||(e.issues?400:503)).json({error:e.status?e.message:e.issues?"Проверьте поля карточки":"Сервис временно недоступен"});
  }};
  function route(method,path,permission,fn){
    app[method](root+path,auth,permit(permission),wrap(async(req,res)=>{
      const room=await allowedRoom(req,req.params.id);
      if(!room)fail("Нет доступа к комнате",403);
      await fn(req,res,room);
    }));
  }
  async function context(room,sid,refresh=true){
    const row=await one(`SELECT s.id,s.game_id,s.started_at,s.remaining_seconds,b.*,t.puzzle,t.epoch,t.question,t.automatic FROM sessions s
      JOIN rooms r ON r.id=s.room_id JOIN krampus_radio_location l ON l.location_id=r.location_id AND l.enabled
      JOIN krampus_radio_book b ON b.game_id=s.game_id LEFT JOIN krampus_radio_state t ON t.session_id=s.id
      WHERE s.room_id=$1 AND s.id=$2 AND s.status='RUNNING'`,[room.id,id.parse(sid)]);
    if(!row)fail("Сессия закончилась или рация выключена");
    if(refresh && row.automatic!==false && row.cards.some(card=>card.sensor)){
      const response=await roomAgentRequest(room.id,"krampus",{operation:"sensors"});
      const values=response.success&&!response.result?.stale?response.result?.values:null;
      const matches=row.cards.filter(card=>values&&card.sensor&&card.sensor.key!=="spareTable"&&values[card.sensor.key]===card.sensor.value);
      const puzzle=matches.length===1?matches[0].id:null;
      if(puzzle!==row.puzzle){
        await db.query(`INSERT INTO krampus_radio_state(session_id,puzzle,epoch) VALUES($1,$2,1)
          ON CONFLICT(session_id) DO UPDATE SET puzzle=$2,epoch=krampus_radio_state.epoch+1,ticket_hash=null
          WHERE krampus_radio_state.automatic AND krampus_radio_state.puzzle IS DISTINCT FROM $2`,[row.id,puzzle]);
        return context(room,sid,false);
      }
    }
    return row;
  }
  async function speech(op,lang,data){
    const synthesis=["speak","frost","sturm"].includes(op);
    const timeout=synthesis?55000:25000;
    const signal=AbortSignal.timeout(timeout);
    const url=(process.env.KRAMPUS_SPEECH_URL||"http://krampus-speech:8082")+"/"+op+"/"+lang;
    // The single synthesizer returns Voice busy after 3s when the other channel
    // is speaking. Only retry rejected jobs, within the original time budget.
    for(let attempt=0;attempt<7;attempt++){
      const response=await fetch(url,{method:"POST",body:data,signal});
      if(response.ok)return response;
      if(response.status!==503||!synthesis||!(await response.text()).includes("Voice busy"))break;
    }
    fail("Не удалось обработать звук",503);
  }
  const pendingClips=new Map();
  function generatedClip(answer,language,voice){
    const key=audioKey(answer,language,voice,null);
    // Both channels can request the same new hint before the cache write completes.
    if(!pendingClips.has(key)){
      pendingClips.set(key,loadClip(key,answer,language,voice).finally(()=>pendingClips.delete(key)));
    }
    return pendingClips.get(key);
  }
  async function loadClip(key,answer,language,voice){
    const cached=await one("SELECT audio FROM krampus_radio_audio WHERE key=$1",[key]);
    if(cached)return Buffer.from(cached.audio);
    let bytes;
    try{bytes=await readFile(phraseFile(key));}
    catch(error){
      if(error.code!=="ENOENT")throw error;
      if(voice==="sturm"){
        try {
          const pcm=await synthesizeSturm(answer,language);
          const result=await speech("sturm",language,pcm);
          bytes=Buffer.from(await result.arrayBuffer());
          if(!bytes.length||!result.headers.get("content-type")?.startsWith("audio/mpeg"))throw new Error("Missing audio");
        } catch {
          fail("Не удалось озвучить подсказку голосом Крампуса. Попробуйте ещё раз или выберите другой голос в настройках.",503);
        }
      }else bytes=Buffer.from(await (await speech(voice==="frost"?"frost":"speak",language,answer)).arrayBuffer());
    }
    const inserted=await one("INSERT INTO krampus_radio_audio VALUES($1,$2,'audio/mpeg') ON CONFLICT DO NOTHING RETURNING key",[key,bytes]);
    if(inserted)return bytes;
    return Buffer.from((await one("SELECT audio FROM krampus_radio_audio WHERE key=$1",[key])).audio);
  }
  const demoBookFrom=`FROM krampus_radio_book b JOIN games g ON g.id=b.game_id
    JOIN rooms r ON r.id=g.room_id JOIN krampus_radio_location l ON l.location_id=r.location_id AND l.enabled
    WHERE lower(r.name)='krampus house' ORDER BY g.id LIMIT 1`;
  app.get("/krampus-radio/demo/voice/:lang",wrap(async(req,res)=>{
    const lang=z.enum(["de","en","ru"]).parse(req.params.lang);
    const voice=radioVoice.optional().parse(req.query.voice)??(await one("SELECT b.voice "+demoBookFrom))?.voice??"sturm";
    res.set("Cache-Control","no-store");
    res.type("audio/mpeg").send(await readFile(phraseFile(audioKey(voiceProfile.samples[lang],lang,voice,null))));
  }));
  route("get","/book","rooms:read",async(req,res,room)=>{
    const book=await one(`SELECT b.*,l.enabled FROM games g JOIN krampus_radio_book b ON b.game_id=g.id
      JOIN krampus_radio_location l ON l.location_id=$2 WHERE g.room_id=$1 ORDER BY g.id LIMIT 1`,[room.id,room.location_id]);
    res.json(book||null);
  });
  route("put","/book","rooms:manage",async(req,res,room)=>{
    const b=z.object({game_id:id,language:z.enum(["ru","de"]),ttl:z.number().int().min(15).max(600),
      voice:radioVoice,writer:z.enum(["luna","qwen","book"]).default("luna"),microphone:z.enum(["phone","operator"]).default("phone"),conversation_enabled:z.boolean().optional(),output_device:z.string().max(120).default(""),cards,enabled:z.boolean(),revision:z.number().int()}).parse(req.body);
    const saved=await one(`WITH changed AS (UPDATE krampus_radio_book b SET language=$3,ttl=$4,cards=$5,revision=revision+1,voice=$9,microphone=$10,output_device=$11,writer=$12,conversation_enabled=coalesce($13,b.conversation_enabled)
      FROM games g WHERE b.game_id=$1 AND g.id=b.game_id AND g.room_id=$2 AND b.revision=$7 RETURNING b.game_id)
      UPDATE krampus_radio_location SET enabled=$6 WHERE location_id=$8 AND EXISTS(SELECT 1 FROM changed) RETURNING enabled`,
      [b.game_id,room.id,b.language,b.ttl,JSON.stringify(b.cards),b.enabled,b.revision,room.location_id,b.voice,b.microphone,b.output_device,b.writer,b.conversation_enabled??null]);
    if(!saved)fail("Настройки изменились, обновите страницу");res.json(saved);
  });
  route("get","/session/:sid","rooms:read",async(req,res,r)=>{
    const state=await context(r,req.params.sid);
    const history=await db.query("SELECT action,observed_at FROM krampus_radio_action WHERE session_id=$1 ORDER BY observed_at,action",[state.id]);
    if(state.question?.key){
      const recorded=await one("SELECT corrected FROM krampus_radio_utterance WHERE question_key=$1 AND session_id=$2",[state.question.key,state.id]);
      if(recorded?.corrected)state.question.corrected=recorded.corrected;
    }
    const replay=await one(`SELECT id,answer,status FROM krampus_radio_draft
      WHERE session_id=$1 AND epoch=$2 AND revision=$3 AND (status='finished' OR status='started'
      OR (status IN ('queued','accepted') AND expires>now()))
      ORDER BY created_at DESC,id DESC LIMIT 1`,[state.id,state.epoch,state.revision]);
    res.json({...state,replay,actions:history.rows});
  });
  route("post","/correction","devices:command",async(req,res,r)=>{
    const v=z.object({session:id,key:id,text:phrase}).parse(req.body);
    const c=await context(r,v.session,false);
    if(c.question?.key!==v.key)fail("Вопрос команды изменился");
    await db.query("UPDATE krampus_radio_utterance SET corrected=NULLIF($3,original) WHERE session_id=$1 AND question_key=$2",[c.id,v.key,v.text]);
    res.json({ok:true});
  });
  route("post","/stage","devices:command",async(req,res,r)=>{
    const c=await context(r,req.body.session);
    if(req.body.puzzle!==null&&!c.cards.some(x=>x.id===req.body.puzzle))fail("Неизвестная загадка");
    await db.query(`INSERT INTO krampus_radio_state(session_id,puzzle,epoch,automatic) VALUES($1,$2,1,$2::text IS NULL)
      ON CONFLICT(session_id) DO UPDATE SET puzzle=excluded.puzzle,automatic=excluded.automatic,epoch=krampus_radio_state.epoch+1,
      ticket_hash=null,question=null`,[c.id,req.body.puzzle]);res.json({ok:true});
  });
  route("post","/listen","devices:command",async(req,res,r)=>{
    const c=await context(r,req.body.session),nonce=crypto.randomBytes(24).toString("hex");
    const ticket=sign("listen/"+c.id+"/"+nonce).slice(0,48);
    await db.query(`INSERT INTO krampus_radio_state(session_id,ticket_hash,listen_nonce,ticket_until) VALUES($1,$2,$3,now()+interval '3 minutes')
      ON CONFLICT(session_id) DO UPDATE SET ticket_hash=excluded.ticket_hash,listen_nonce=excluded.listen_nonce,ticket_until=excluded.ticket_until,question=krampus_radio_state.question-'phase'`,[c.id,digest(ticket),nonce]);
    res.json({ticket,channel:c.id+"."+sign("channel/"+c.id),language:c.language});
  });
  route("post","/pair","devices:command",async(req,res,r)=>{
    const c=await context(r,req.body.session);
    await db.query("INSERT INTO krampus_radio_state(session_id) VALUES($1) ON CONFLICT DO NOTHING",[c.id]);
    res.json({channel:c.id+"."+sign("channel/"+c.id),language:c.language});
  });
  function channelSession(channel){
    const [sid,sig]=z.string().regex(/^[0-9a-f-]{36}\.[0-9a-f]{64}$/).parse(channel).split(".");
    if(!crypto.timingSafeEqual(Buffer.from(sig),Buffer.from(sign("channel/"+sid))))fail("Рация закрыта",410);
    return sid;
  }
  async function channelState(sid){
    const row=await one(`SELECT t.listen_nonce,b.language,b.microphone,t.ticket_hash IS NOT NULL AND t.ticket_until>now() AS armed
      FROM sessions s JOIN krampus_radio_state t ON t.session_id=s.id JOIN rooms r ON r.id=s.room_id
      JOIN krampus_radio_location l ON l.location_id=r.location_id AND l.enabled JOIN krampus_radio_book b ON b.game_id=s.game_id
      WHERE s.id=$1 AND s.status='RUNNING'`,[sid]);
    if(!row)fail("Рация закрыта",410);
    return row;
  }
  app.post("/krampus-radio/channel",wrap(async(req,res)=>{
    const sid=channelSession(req.body.channel),row=await channelState(sid);
    res.json({language:row.language,microphone:row.microphone,ticket:row.armed?sign("listen/"+sid+"/"+row.listen_nonce).slice(0,48):null});
  }));
  async function beginTransmission(sid){
    const nonce=crypto.randomBytes(24).toString("hex"),ticket=sign("listen/"+sid+"/"+nonce).slice(0,48);
    const changed=await one(`UPDATE krampus_radio_state t SET listen_nonce=$2,ticket_hash=$3,
      ticket_until=now()+interval '50 seconds',question=coalesce(t.question,'{}'::jsonb)||'{"phase":"recording"}'::jsonb
      FROM sessions s JOIN rooms r ON r.id=s.room_id JOIN krampus_radio_location l ON l.location_id=r.location_id AND l.enabled
      WHERE t.session_id=s.id AND s.id=$1 AND s.status='RUNNING' AND
      (COALESCE(t.question->>'phase','') NOT IN ('recording','processing') OR t.ticket_until<=now()) RETURNING t.session_id`,[sid,nonce,digest(ticket)]);
    if(!changed)fail("Канал занят или игра завершена");return ticket;
  }
  if(io){
    const radio=io.of("/krampus-intercom");
    radio.use(async(socket,next)=>{
      try{
        const input=socket.handshake.auth;
        const sid=input.channel?channelSession(input.channel):id.parse(input.session);
        if(!input.channel){
          const user=await verifyOperator(input.token);
          const permissions=user.permissions||[];
          if(!permissions.some(p=>["*","devices:*","devices:command"].includes(p)))fail("Нет доступа",403);
          const room=await allowedRoom({user},id.parse(input.room));
          if(!room)fail("Нет доступа",403);
          await context(room,sid,false);socket.data.expires=user.exp*1000;
        }
        const state=await channelState(sid);
        Object.assign(socket.data,{sid,phone:Boolean(input.channel),language:state.language,microphone:state.microphone});
        next();
      }catch(error){next(new Error(error.status===410?"RADIO_CLOSED":"RADIO_UNAVAILABLE"));}
    });
    radio.on("connection",socket=>{
      const {sid,phone,language,microphone}=socket.data;
      if(!phone)socket.join(sid);
      const phoneGroup="phones/"+sid;
      if(phone)socket.join(phoneGroup);
      const presence=()=>radio.to(sid).to(phoneGroup).emit("presence",{
        players:radio.adapter.rooms.get(phoneGroup)?.size||0,operators:radio.adapter.rooms.get(sid)?.size||0
      });
      socket.emit("ready",{language,microphone});presence();
      let ticket=null,until=0,bytes=0,pending=false,checking=false;
      const check=setInterval(async()=>{
        if(checking)return;checking=true;
        try{await channelState(sid);if(socket.data.expires<=Date.now())throw Error();}
        catch{socket.emit("closed");socket.disconnect(true);}
        finally{checking=false;}
      },3000);
      if(phone){
        socket.on("transmit",async(ack)=>{
          if(typeof ack!=="function")return;
          if(pending||until>Date.now())return ack({error:"BUSY"});
          pending=true;
          try{ticket=await beginTransmission(sid);until=Date.now()+16500;bytes=0;socket.to(sid).emit("air",true);ack({ticket});}
          catch{ack({error:"BUSY"});}finally{pending=false;}
        });
        socket.on("pcm",data=>{
          if(!ticket||Date.now()>until||!Buffer.isBuffer(data)||data.length>8192||data.length%2)return;
          bytes+=data.length;if(bytes<=16000*2*17)socket.to(sid).emit("pcm",data);
        });
        socket.on("end",()=>{if(ticket)socket.to(sid).emit("air",false);ticket=null;until=0;});
      }
      socket.on("disconnect",()=>{
        clearInterval(check);presence();
        if(ticket){
          socket.to(sid).emit("air",false);
          // Release the floor if a handset disappeared before finishing its transmission.
          void db.query("UPDATE krampus_radio_state SET ticket_hash=null,question=question-'phase' WHERE session_id=$1 AND ticket_hash=$2 AND question->>'phase'='recording'",[sid,digest(ticket)]).catch(()=>{});
        }
      });
    });
  }
  app.post("/krampus-radio/recording",wrap(async(req,res)=>{
    const ticket=z.string().regex(/^[0-9a-f]{48}$/).parse(req.body.ticket);
    const row=await one(`UPDATE krampus_radio_state t SET question=coalesce(t.question,'{}'::jsonb)||'{"phase":"recording"}'::jsonb
      FROM sessions s WHERE s.id=t.session_id AND s.status='RUNNING' AND ticket_hash=$1 AND ticket_until>now() RETURNING s.id`,[digest(ticket)]);
    if(!row)fail("Запрос закрыт",410);res.json({ok:true});
  }));
  // Run demo turns in arrival order on the shared speech worker.
  let demoTail=Promise.resolve();
  app.post("/krampus-radio/demo/question",wrap(async(req,res)=>{
    res.set("Cache-Control","no-store");
    const {data,previous,minutes}=z.object({minutes:z.number().int().min(1).max(120).optional(),data:z.string().min(4).max(640344).regex(/^[A-Za-z0-9+/]+={0,2}$/),
      previous:z.string().max(12000).nullish()}).parse(req.body);
    const predecessor=demoTail;
    let release;
    demoTail=new Promise(resolve=>{release=resolve;});
    await predecessor;
    try{
      if(res.destroyed)return;
      const book=await one("SELECT b.cards,b.voice,b.revision,b.writer,b.game_id "+demoBookFrom);
      if(!book)fail("DEMO_UNAVAILABLE",503);
      const heard=await (await speech("hear-pcm","auto",Buffer.from(data,"base64"))).json();
      const history=await demoHistory(book,previous);
      const last=history.turns.findLast(t=>t.role==="krampus");
      const dialect=dialectFollowup(heard,last?.language);
      const {text,unclear}=heard;
      const language=dialect?"de":heard.language;
      book.dialogue=history.turns;book.language=language;
      const prior=history.state;
      const kind=classify(text,book.cards);
      if(kind==="fault" || (kind==="help"&&!ordinaryHelp(text,book.cards)))
        return res.json({text,language,kind,answer:null,context:await recordDemo(book,history,text,language,null,prior)});
      const acousticGuess=language==="de"?heardCeilingStars(text,book.cards):null;
      const tentative=acousticGuess||(unclear&&language&&text.trim()?tentativeScene(text,book.cards):null);
      const intentRequest=dialect??followupIntent(text);
      const continuation=prior?.puzzle&&(intentRequest||conversationalReply(text));
      if(!language || !text.trim() || (unclear&&!tentative&&!continuation))return res.json({text,language,kind:"unclear",answer:null,context:history.parent??null});
      book.started_at=minutes?new Date():history.started;
      book.remaining_seconds=minutes?minutes*60:3600;
      const adapted=await adaptHint(book,text,last,intentRequest);
      if(intentRequest==="repeat"){
        if(!last)return res.json({text,language,kind:"no-history",answer:null,context:history.parent??null});
        const key=last.audioKey??audioKey(last.text,last.language,book.voice,null);
        const clip=(await one("SELECT audio FROM krampus_radio_audio WHERE key=$1",[key]))?.audio
          ??await readFile(phraseFile(key)).catch(()=>null);
        const audio=clip?"data:audio/mpeg;base64,"+Buffer.from(clip).toString("base64"):null;
        return res.json({text,language,kind:"hint",intent:"repeat",
          answer:last.text,answerLanguage:last.language,audio,context:history.parent});
      }
      const plan=adapted??(book.lunaTrace?null:await coach(book,text));
      if(plan){
        const {answer,card,level,insight}=plan;
        const {stage,specificity,source,minutesAtStep,remaining}=insight;
        const audio=await generatedClip(answer,language,book.voice).then(bytes=>"data:audio/mpeg;base64,"+bytes.toString("base64")).catch(()=>null);
        const state={puzzle:card.id,answer,level,observation:-1,inventory:dialogueState(history.turns).inventory,coach:{stage,specificity,origin:insight.origin}};
        // The public demo never gets the room cards, traces or operator-only notes.
        return res.json({text,language,audio,kind:"hint",intent:plan.intent,answer,insight:{specificity,source,minutesAtStep,remaining,previousHint:history.turns.findLast(t=>t.role==="krampus"&&t.puzzle===card.id)?.text},
          context:await recordDemo(book,history,text,language,answer,state)});
      }
      // Never re-run a rejected plan through the old, less constrained writer.
      if(book.lunaTrace)return res.json({text,language,kind:"operator",answer:null,
        context:await recordDemo(book,history,text,language,null,prior)});
      const resolved=await resolveTopic(text,book,prior);
      const {card,followUp,prompt,anchor,row,inventory,decision}=tentative?{card:tentative}:resolved;
      const same=card&&prior?.puzzle===card.id;
      const reports=card&&!tentative?reportedObservations(card,text):[];
      if(card&&row)reports.unshift(row);
      const grid=!tentative&&(gridStep(card,text,prior,language)??continuedHint(card,text,prior,language));
      const level=resolved.suggested&&!tentative?0:grid?.level??(tentative?1:Math.max(same?Math.min(2,prior.level+(followUp?1:0)):0,observedLevel(reports),gridObservationLevel(card,text)));
      const mentioned=dialogueState(history.turns).inventory|(same?prior.inventory:0)|(inventory??0);
      const report=reports.find(row=>row.next);
      const observation=report?card.observations.indexOf(report):same?prior.observation:-1;
      let answer=prompt?.[language]??clarification[language];
      if(tentative){
        const opener={de:"Falls ich euch richtig verstanden habe",ru:"Если я правильно вас понял",en:"If I heard you correctly"};
        answer=opener[language]+": "+(card.levels[language]?.[1]??clarification[language]);
      }
      else if(report)answer=report.next[language]??answer;
      else if(card?.id==="ritual-table")answer=mentioned?reportedTableHint(mentioned,language,card,level):tableAdvice(null,card,book.cards,language).answer;
      else if(card&&!(followUp&&prior?.level===2)){
        answer=observation>=0?nextObservationHint(card,observation,language,level,answer):card.levels[language]?.[level]??answer;
      }
      const priorGuide=same?prior.guide_memory:null;
      const intent=decision??(!reports.some(row=>row.fallbackOnly)&&!tentative&&!followUp&&!inventory&&book.writer!=="luna"&&card?await interpretGuide(text,card,priorGuide,null):null);
      const useGuide=Number.isInteger(intent?.done)||priorGuide?.mode!=="legacy"||answer===clarification[language];
      const firstStep=!same&&!tentative&&!report&&!level&&card?.id!=="ritual-table"&&!card?.recordings?.[language]?.[0];
      const guided=!tentative&&!gridObservationLevel(card,text)&&(!report||Number.isInteger(intent?.done))&&useGuide?guideReply(card,priorGuide,intent??(firstStep?{intent:"start"}:null),language,text):null;
      if(guided)answer=guided.answer;
      if(!report&&card?.id!=="ritual-table"&&Number.isInteger(decision?.lunaStep))answer=card.guide[decision.lunaStep].hint[language]??answer;
      if(grid)answer=grid.answer;
      const tileAnswer=card?.id==="tiles"&&!report?tileHint(book,text,language,null,level):null;
      if(tileAnswer)answer=tileAnswer;
      if(!tentative&&resolved.suggested)answer=card.levels[language][0];
      if(card&&!tentative&&answer!==clarification[language])answer=await writeLunaHint(book,card,text,answer,level);
      const memory=(!tileAnswer&&guided?.memory)||legacyGuide(card,priorGuide,text,answer,language);
      if(memory?.turns?.length)memory.turns.at(-1).answer=answer;
      // Audio comes only from the server-selected hint. The demo has no room command.
      const audio=await generatedClip(answer,language,book.voice).then(bytes=>"data:audio/mpeg;base64,"+bytes.toString("base64")).catch(()=>null);
      const hint=card&&answer!==clarification[language];
      res.json({text,language,audio,kind:hint?"hint":"clarification",answer,
        context:await recordDemo(book,history,text,language,answer,hint?{puzzle:card.id,answer,level:report?0:level,observation,inventory:mentioned,guide_memory:memory}:prompt?{asked:answer}:prior)});
    }finally{release();}
  }));
  app.post("/krampus-radio/question",wrap(async(req,res)=>{
    const {ticket,data,cancel}=z.object({ticket:z.string().regex(/^[0-9a-f]{48}$/),cancel:z.boolean().optional(),data:z.string().max(2000000)}).parse(req.body);
    const slot=await one(`UPDATE krampus_radio_state t SET ticket_hash=null,question=coalesce(t.question,'{}'::jsonb)||'{"phase":"processing"}'::jsonb FROM sessions s JOIN rooms r ON r.id=s.room_id
      JOIN krampus_radio_location l ON l.location_id=r.location_id AND l.enabled JOIN krampus_radio_book b ON b.game_id=s.game_id
      WHERE s.id=t.session_id AND s.status='RUNNING' AND t.ticket_hash=$1 AND t.ticket_until>now()
      RETURNING s.id,t.epoch,t.ticket_until,b.language,b.cards`,[digest(ticket)]);
    if(!slot)fail("Запрос закрыт. Попросите оператора открыть новый.",410);
    const start=Date.now();
    let q;
    if(cancel||data.length<4)q={text:"",unclear:true};
    else try{q=await (await speech("hear","auto",Buffer.from(data,"base64"))).json();}
    catch{q={text:"",unclear:true,error:"Распознавание недоступно"};}
    const kind=classify(q.text,slot.cards);
    if(q.text.trim()&&dialectFollowup(q,"de")){
      const last=await one("SELECT answer_language FROM krampus_radio_draft WHERE session_id=$1 AND epoch=$2 AND status='finished' ORDER BY created_at DESC,id DESC LIMIT 1",[slot.id,slot.epoch]);
      q.dialectIntent=dialectFollowup(q,last?.answer_language);
      if(q.dialectIntent)q.language="de";
    }
    const followup=q.dialectIntent??followupIntent(q.text);
    if((!q.text.trim()||q.unclear&&!followup)&&kind!=="fault"&&kind!=="help"){
      const kept=await one(`UPDATE krampus_radio_state t SET question=NULLIF(question-'phase','{}'::jsonb)
        WHERE session_id=$1 AND epoch=$2 AND ticket_hash IS NULL AND date_trunc('milliseconds',ticket_until)=$3
        AND EXISTS(SELECT 1 FROM sessions WHERE id=t.session_id AND status='RUNNING') RETURNING session_id`,
        [slot.id,slot.epoch,slot.ticket_until]);
      if(!kept)fail("Запись закрыта из-за смены этапа или сессии",410);
      return res.json({ok:true,ignored:true});
    }
    if(kind==="fault"){
      const room=await one("SELECT room_id FROM sessions WHERE id=$1",[slot.id]);
      const sample=await readSensors(room.room_id,slot.id).catch(()=>null);
      const key=/mask|маск/iu.test(q.text)?"mask":/rope|seil|вер[её]в/iu.test(q.text)?"rope":null;
      const reading=key&&sensorValue(sample,key);
      q.evidence=reading!=null?"Последнее свежее показание "+key+" = "+reading+" ("+(sample?.result?.updatedAt??"время неизвестно")+").":"Свежего показания по этой неисправности нет.";
    }
    const stored=await one(`WITH received AS (UPDATE krampus_radio_state SET question=$4 WHERE session_id=$1 AND epoch=$2 AND ticket_hash IS NULL AND date_trunc('milliseconds',ticket_until)=$3 AND EXISTS (SELECT 1 FROM sessions s JOIN rooms r ON r.id=s.room_id JOIN krampus_radio_location l ON l.location_id=r.location_id AND l.enabled WHERE s.id=$1 AND s.status='RUNNING') RETURNING session_id,question) INSERT INTO krampus_radio_utterance(question_key,session_id,original,language,kind) SELECT (question->>'key')::uuid,session_id,coalesce(question->>'text',''),question->>'language',question->>'kind' FROM received RETURNING session_id`,
      [slot.id,slot.epoch,slot.ticket_until,JSON.stringify({...q,kind:kind==="help"&&ordinaryHelp(q.text,slot.cards)?"assistance":kind==="fault"||kind==="help"?kind:q.unclear&&!followup?"unclear":"question",ms:Date.now()-start,key:crypto.randomUUID()})]);
    if(!stored)fail("Запись закрыта из-за смены этапа или сессии",410);
    res.json({ok:true});
  }));
  async function readSensors(roomId,sessionId){
    const sample=await roomAgentRequest(roomId,"krampus",{operation:"sensors"});
    await observeKrampus(db,roomId,sessionId,sample);
    const history=await db.query("SELECT action,observed_at FROM krampus_radio_action WHERE session_id=$1 ORDER BY observed_at,action",[sessionId]);
    const transitions=await db.query("SELECT measured_at,key,before_value,after_value FROM krampus_sensor_event WHERE session_id=$1 ORDER BY measured_at,key",[sessionId]);
    return {...sample,events:[...history.rows,...transitions.rows].sort((a,b)=>new Date(a.observed_at??a.measured_at)-new Date(b.observed_at??b.measured_at)),actions:history.rows.map(row=>row.action)};
  }
  async function validateSensorReading(draft){
    if(!draft?.table_reading)return;
    const sample=await readSensors(draft.room_id,draft.session_id);
    let current=tableReadingKey(tableReading(sample));
    if(draft.table_reading.startsWith("{")){
      const saved=JSON.parse(draft.table_reading);
      const book=await one("SELECT b.cards FROM krampus_radio_draft d JOIN sessions s ON s.id=d.session_id JOIN krampus_radio_book b ON b.game_id=s.game_id WHERE d.id=$1",[draft.id]);
      current=hintReading(book?.cards.find(c=>c.id===saved.card),sample,saved.withTable);
    }
    if(current!==draft.table_reading){
      await db.query("UPDATE krampus_radio_draft SET status='expired' WHERE id=$1 AND status IN ('draft','queued','accepted')",[draft.id]);
      fail("Показания датчиков изменились или недоступны. Подготовьте подсказку заново.");
    }
  }
  async function proposal(req,r){
    const v=z.object({session:id,puzzle:phrase.nullable().optional(),topicOverride:phrase.optional(),questionKey:id.optional(),epoch:z.number().int(),question:phrase,level:z.number().int().min(0).max(2).optional(),answer:phrase.optional()}).parse(req.body);
    const c=await context(r,v.session);
    if(c.epoch!==v.epoch)fail("Загадка изменилась");
    const kind=classify(v.question,c.cards);
    if(kind==="fault"){
      const evidence=await readSensors(r.id,c.id);
      const key=/mask|маск/iu.test(v.question)?"mask":/rope|seil|вер[её]в/iu.test(v.question)?"rope":null;
      const reading=key&&sensorValue(evidence,key);
      fail("Нужно вмешательство оператора. Команда сообщила: «"+v.question+"»."+(reading!=null?" Свежий сигнал "+key+" = "+reading+".":""));
    }
    if(kind==="help"&&!ordinaryHelp(v.question,c.cards))fail("Нужно вмешательство оператора");
    let card;
    let reading,reason,previous,followUp,prompt,row,inventory,decision,suggested;
    let conversation,sample;
    if(v.questionKey){
      if(c.question?.key!==v.questionKey)fail("Вопрос команды изменился");
      if(["en","ru","de"].includes(c.question.language))c.language=c.question.language;
      await db.query("UPDATE krampus_radio_utterance SET corrected=NULLIF($3,original) WHERE session_id=$1 AND question_key=$2",[c.id,v.questionKey,v.question]);
      sample=await readSensors(r.id,c.id);
      c.evidence=sensorEvidence(sample);
      c.topicOverride=v.topicOverride;
      c.dialogue=c.conversation_enabled?await liveDialogue(db,c.id):[];
      c.currentQuestionRecorded=true;
      const conflict=ropeDisagreement(v.question,sample);
      if(conflict)fail(conflict);
      // The operator is saving words already proposed for a particular card.
      // Checking that card's sensors again must not run a second topic selection.
      if(c.writer==="luna"&&v.answer&&typeof req.body.tableReading==="string"){
        let saved;
        try{saved=JSON.parse(req.body.tableReading);}catch{fail("Подготовьте подсказку заново.");}
        const selected=c.cards.find(item=>item.id===saved?.card);
        if(!selected||typeof saved.withTable!=="boolean")fail("Подготовьте подсказку заново.");
        const current=hintReading(selected,sample,saved.withTable);
        if(current!==req.body.tableReading||sensorValue(sample,"game")===0||JSON.parse(current).lidConflict)
          fail("Показания датчиков изменились. Подготовьте подсказку заново.");
        return {c,card:selected,answer:v.answer,level:v.level??0,reading:current,fixed:true};
      }
      if(!v.answer){
        if(sensorValue(sample,"game")===0)fail("Контроллер комнаты в режиме сброса. Проверьте запуск игры.");
        const requested=z.number().int().min(1).max(5).optional().parse(req.body.specificity);
        c.topicOverride=v.topicOverride||(c.automatic===false?c.puzzle:null);
        const dialect=c.question.text===v.question?c.question.dialectIntent:null;
        const intent=!v.topicOverride&&v.level==null&&requested==null?(dialect??followupIntent(v.question)):null;
        let adapted;
        if(intent){
          const last=await one(`SELECT id,answer AS text,answer_language AS language,puzzle,level,guide_memory->'coach' AS coach,table_reading
            FROM krampus_radio_draft WHERE session_id=$1 AND epoch=$2 AND revision=$3 AND status='finished'
            ORDER BY created_at DESC,id DESC LIMIT 1`,[c.id,c.epoch,c.revision]);
          if(!last&&intent==="repeat")fail("В этой игре пока нет озвученной подсказки для повтора.");
          if(last){
            const selected=c.cards.find(item=>item.id===last.puzzle);
            const saved=last.table_reading?.startsWith("{")?JSON.parse(last.table_reading):null;
            const withTable=saved?.withTable??false;
            const changed=saved&&hintReading(selected,sample,withTable)!==last.table_reading;
            if(changed&&intent==="repeat")fail("Этап изменился. Проверьте показания перед новой подсказкой.");
            // With new sensor evidence, select a new step instead of deepening a solved one.
            if(!changed)adapted=await adaptHint(c,v.question,last,intent);
            if(intent==="repeat"){
              return {c,card:selected,level:last.level,answer:last.text,replayId:last.id,intent:"repeat",fixed:true,
                reason:"Игроки просят повторить запись."};
            }
            if(adapted){
              const current=hintReading(adapted.card,sample,["ritual-table","lid"].includes(adapted.card.id));
              if(JSON.parse(current).lidConflict)fail("Одновременно сработали оба концевика крышки. Проверьте механизм.");
              return {c,...adapted,reading:current,fixed:true};
            }
          }
        }
        const plan=c.lunaTrace?null:await coach(c,v.question,requested??(v.level==null?undefined:1+2*v.level));
        if(plan){
          const withTable=["ritual-table","lid"].includes(plan.card.id);
          const current=hintReading(plan.card,sample,withTable);
          if(JSON.parse(current).lidConflict)fail("Одновременно сработали оба концевика крышки. Проверьте механизм.");
          return {c,...plan,reading:current,fixed:true};
        }
        if(c.lunaTrace)fail("Нет проверенной подсказки для этого этапа. Проверьте ход игры и выберите загадку вручную.");
        c.topicOverride=v.topicOverride;
      }
      conversation=dialogueState(c.dialogue);
      previous=await one(`SELECT puzzle,level,status,answer,guide_memory,dialogue_observation,table_reading,CASE WHEN puzzle IS NULL THEN answer END AS asked FROM krampus_radio_draft WHERE session_id=$1 AND started_at IS NOT NULL AND ($2 OR (epoch=$3 AND revision=$4 AND started_at>now()-interval '5 minutes')) ORDER BY started_at DESC,id DESC LIMIT 1`,[c.id,Boolean(c.conversation_enabled),c.epoch,c.revision]);
      if(previous?.status==="error")previous={...previous,level:-1,guide_memory:null,dialogue_observation:null};
      ({card,followUp,reason,prompt,row,inventory,decision,suggested}=await resolveTopic(v.question,c,previous));
      if(v.topicOverride){
        card=c.cards.find(item=>item.id===v.topicOverride);
        if(!card)fail("Загадка удалена из базы");
        reason="Для этого вопроса загадку выбрал оператор.";row=inventory=decision=undefined;followUp=false;
      }
      if(!card&&!prompt&&c.automatic===false&&c.puzzle&&(!previous||followUp)&&conversationalReply(v.question)){
        card=c.cards.find(x=>x.id===c.puzzle);
        reason=c.automatic?"Использован текущий этап игры.":"Использован этап, выбранный оператором.";
      }

      if(!card){
        if(req.body.tableReading!=null)fail("Тема вопроса изменилась. Подготовьте подсказку заново.");
        return {c,card:null,answer:v.answer||prompt?.[c.language]||clarification[c.language],level:0,reason};
      }
    }else{
      card=c.cards.find(x=>x.id===v.puzzle);
      if(!card||c.puzzle!==v.puzzle)fail("Загадка изменилась");
    }
    const tableQuestion=questionTopic(v.question,c.cards).some(m=>m.id==="ritual-table");
    const names=card.name.toLowerCase().split(/[^\p{L}]+/u).filter(w=>w.length>=3);
    const asksAboutItem=tokens(v.question).some(w=>names.some(name=>w.startsWith(name)));
    const describesPuzzle=observations(card,tokens(v.question)).some(row=>!row.contextOnly);
    const withTable=card.id==="ritual-table" || tableItems.some(item=>item.card===card.id)&&!describesPuzzle&&(tableQuestion||asksAboutItem&&card.id!=="book");
    sample??=await readSensors(r.id,c.id);
    if(sensorValue(sample,"game")===0)fail("Контроллер комнаты в режиме сброса. Проверьте запуск игры.");
    let fixedAnswer;
    if(withTable){
      const bits=tableReading(sample);
      const advice=tableAdvice(bits,card,c.cards,c.language);
      reason=[reason,advice.reason].filter(Boolean).join(" ");
      if(advice.card){
        card=advice.card;
        if(bits&&card.placementHint)fixedAnswer=card.placementHint[c.language];
      }
      else if(!bits&&card.id==="ritual-table"&&(inventory||conversation?.inventory))fixedAnswer=reportedTableHint((inventory??0)|(conversation?.inventory??0),c.language,card,v.level??0);
      else if(bits||card.id==="ritual-table"&&!row?.next&&!reportedObservations(card,v.question).some(row=>row.next))fixedAnswer=advice.answer;
    }
    const ankhStage=card.id==="ankh"?tileStage(c,v.question,sample):0;
    const index=matchingRule(card,sample);
    const rule=ankhStage>=2?undefined:card.sensorHints?.[index];
    if(rule && (!fixedAnswer || (card.id==="ritual-table"&&tableReading(sample)==="00000"))){
      reason=[reason,rule.reason].filter(Boolean).join(" ");
      fixedAnswer=undefined;
    }
    if(["ritual-table","lid"].includes(card.id)&&sensorValue(sample,"tableTop")===1&&sensorValue(sample,"tableBottom")===1)
      fail("Одновременно сработали оба концевика крышки. Проверьте механизм.");
    if(!rule&&card.sensorHints?.length&&!withTable){
      const evidence=sample?.result?.stale===false?"Для этой реплики нет подтверждённого признака этапа.":"Свежих показаний нет. Используется карточка загадки.";
      reason=[reason,evidence].filter(Boolean).join(" ");
    }
    reading=hintReading(card,sample,withTable);
    if(Object.hasOwn(req.body,"tableReading")&&req.body.tableReading!==reading)fail("Показания датчиков изменились. Подготовьте подсказку заново.");
    if(ankhStage>=2&&!fixedAnswer){
      const next=tileHint(c,v.question,c.language,sample,v.level??0,ankhStage);
      if(next)return {c,card,answer:v.answer||next,level:v.level??0,reading,fixed:true,
          reason:ankhWasPlaced(sample)?"Датчик места анкха уже сработал в этой игре.":"Команда уже получила анкх. Учитываем дальнейший ход игры."};
    }
    if(suggested&&!rule&&!fixedAnswer){
      const level=v.level??0;
      return {c,card,answer:v.answer||card.levels[c.language][level],level,reason,reading,fixed:true};
    }
    const reports=reportedObservations(card,v.question);
    if(row&&card.observations?.includes(row))reports.unshift(row);
    const report=reports.find(row=>row.next);
    const confirmed=rule?.when.some(([key])=>["rope","mask","bearItem","puzzle15","pulledRope","activatedMask","triggeredTooth","reachedTileThreshold","plate1Home","plate2Home","plate3Home","plate4Home","tableTop","tableBottom","mortar"].includes(key));
    let observation=-1;
    if(report&&!fixedAnswer&&(!confirmed||card.id==="crystal"||rule?.when.some(([key])=>report.afterSensor?.includes(key)))){
      reason=[reason,"Команда описала, что уже сделала или заметила."].filter(Boolean).join(" ");
      fixedAnswer=report.next[c.language]??clarification[c.language];
      observation=card.observations.indexOf(report);
    }
    if(card.id==="tiles"&&!rule&&!fixedAnswer){
      const step=tileHint(c,v.question,c.language,sample,v.level??0);
      if(step)return {c,card,answer:v.answer||step,reason:reason||"Подсказка учитывает, какие шаги подтверждены в этой игре.",level:v.level??0,reading,observation,fixed:true};
    }
    if(!rule&&!fixedAnswer&&!withTable&&v.level===undefined&&Number.isInteger(decision?.lunaStep)){
      const answer=card.guide[decision.lunaStep].hint[c.language];
      if(answer)return {c,card,answer:v.answer||answer,level:0,reading,reason,observation,fixed:true};
    }
    const grid=c.conversation_enabled&&v.questionKey&&!rule&&!fixedAnswer&&(gridStep(card,v.question,previous,c.language,v.level)??continuedHint(card,v.question,previous,c.language,v.level));
    if(grid)return {c,card,answer:v.answer||grid.answer,level:grid.level,reason:grid.reason,reading,observation,fixed:true};
    if(v.questionKey&&!reports.some(row=>row.fallbackOnly)&&!confirmed&&!gridObservationLevel(card,v.question)&&(!fixedAnswer||Number.isInteger(decision?.done)&&!withTable)&&!rule&&!inventory&&v.level===undefined){
      const memory=previous?.puzzle===card.id?previous.guide_memory:null;
      const intent=decision??(c.writer!=="luna"?await interpretGuide(v.question,card,memory,reason??reading):null);
      if(Number.isInteger(intent?.done)||memory?.mode!=="legacy"||previous?.level===2){
        const guided=guideReply(card,memory,intent,c.language,v.question);
        if(guided)return {c,card,reason,answer:v.answer||guided.answer,level:0,reading,observation:-1,fixed:true,memory:guided.memory};
      }
    }
    if(fixedAnswer)return {c,card,answer:v.answer||fixedAnswer,level:v.level??0,reading,reason,fixed:true,observation};
    const prior=await one(`SELECT max(level) AS level FROM krampus_radio_draft WHERE session_id=$1 AND puzzle=$2
      AND epoch=$3 AND revision=$4 AND table_reading IS NOT DISTINCT FROM $5 AND started_at IS NOT NULL`,[c.id,card.id,c.epoch,c.revision,reading]);
    const floor=confirmed?0:Math.max(observedLevel(reports),gridObservationLevel(card,v.question));
    const level=v.level??Math.max(floor,Math.min(2,(prior.level??-1)+1));
    if(floor>0)reason=[reason,"Команда уже описала этот признак загадки."].filter(Boolean).join(" ");
    const previousRow=previous?.puzzle===card.id?card.observations?.[previous.dialogue_observation]:null;
    if(previousRow&&(!confirmed||previousRow.afterSensor?.some(key=>rule?.when.some(([input])=>input===key)))){
      observation=previous.dialogue_observation;
      return {c,card,answer:v.answer||nextObservationHint(card,observation,c.language,level,clarification[c.language]),level,reason,reading,observation,fixed:true};
    }
    if(followUp&&previous?.level===2&&previous.table_reading===reading&&v.level===undefined)
      return {c,card,answer:v.answer||clarification[c.language],level,reason,reading,fixed:true};
    if(v.questionKey&&!v.answer&&v.level===undefined&&level===0&&!rule&&!withTable&&!card.recordings?.[c.language]?.[0]){
      const guided=guideReply(card,null,{intent:"start"},c.language,v.question);
      const original=card.levels[c.language]?.[0];
      const available=original&&await access(phraseFile(audioKey(original,c.language,c.voice,null))).then(()=>true,()=>false);
      if(guided&&!available)return {c,card,answer:guided.answer,level,reason,reading,fixed:true,memory:guided.memory};
    }
    const answer=v.answer||(rule?.levels??card.levels)[c.language]?.[level]||clarification[c.language];
    return {c,card,answer,level,reason,reading};
  }
  route("post","/proposal","devices:command",async(req,res,r)=>{
    const {answer,level,c,card,reason,reading,fixed,insight,replayId,intent}=await proposal(req,r);
    const debug={session:c.id,question:req.body.question,dialogue:c.dialogue??[],...c.lunaTrace};
    if(replayId)return res.json({debug,answer,level,replayId,intent,reason,topicId:card?.id??null});
    const topic={debug,insight,intent,topicId:card?.id??null,clarifying:!card,reason,tableReading:reading};
    if(!insight&&c.writer==="luna"&&req.body.questionKey&&!req.body.answer&&card&&answer!==clarification[c.language]){
      const spoken=await writeLunaHint(c,card,req.body.question,answer,level);
      debug.writing=c.writingTrace;
      return res.json({answer:spoken,level,...topic});
    }
    if(!card||fixed)return res.json({answer,level,...topic});
    const key=audioKey(answer,c.language,c.voice,null);
    const prepared=card.recordings?.[c.language]?.[level] || await access(phraseFile(key)).then(()=>true,()=>false)
      || await one("SELECT 1 FROM krampus_radio_audio WHERE key=$1",[key]);
    if(req.body.answer || c.writer!=="qwen" || prepared)return res.json({answer,level,...topic});
    const address=c.language==="en"?["Listen closely","Travellers"]:c.language==="de"?["Hört gut zu","Reisende"]:["Слушайте внимательно","Путники"];
    const options=[answer,...address.map(word=>word+" — "+answer.charAt(0).toLocaleLowerCase(c.language)+answer.slice(1))];
    const history=await db.query("SELECT answer FROM krampus_radio_draft WHERE session_id=$1 AND status IN ('started','finished') ORDER BY created_at DESC LIMIT 3",[c.id]);
    try{
      const response=await fetch((process.env.KRAMPUS_WRITER_URL||"http://krampus-writer:8083")+"/phrase",{
        method:"POST",headers:{"content-type":"application/json"},signal:AbortSignal.timeout(3500),
        body:JSON.stringify({question:req.body.question,puzzle:card.name,facts:card.facts,scene:card.scene,sensorEvidence:reason,struggle:card.difficulty,previous:history.rows,options})
      });
      const result=response.ok&&await response.json();
      if(result&&options.includes(result.answer)&&result.answer.length<=350)return res.json({answer:result.answer,level,...topic});
    }catch{/* The approved wording is available when the local model is busy. */}
    res.json({answer,level,...topic});
  });
  route("post","/draft","devices:command",async(req,res,r)=>{
    const {c,card,answer,level,reading,observation,memory,replayId}=await proposal(req,r);
    if(replayId)fail("Подтвердите повтор последней записи.");
    let storedMemory=memory;
    if(!storedMemory&&card?.guide?.length&&req.body.questionKey){
      const last=await one("SELECT guide_memory FROM krampus_radio_draft WHERE session_id=$1 AND puzzle=$2 AND started_at IS NOT NULL ORDER BY started_at DESC LIMIT 1",[c.id,card.id]);
      storedMemory=legacyGuide(card,last?.guide_memory,req.body.question,answer,c.language);
      for(const [step,entry] of card.guide.entries())for(const mode of ["ask","hint"]){
        if(entry[mode]?.[c.language]===answer)Object.assign(storedMemory,{step,mode});
      }
    }
    if(req.body.coach&&req.body.questionKey&&card){
      const checkpoint=z.object({origin:z.enum(["luna","local","unavailable","wrong-stage","rejected","operator"]).optional(),stage:z.string().regex(/^[a-z0-9_-]{1,60}\/[a-zA-Z]+$/),specificity:z.number().int().min(1).max(5)}).parse(req.body.coach);
      if(checkpoint.stage.startsWith(card.id+"/")){
        storedMemory??={turns:[{text:req.body.question,answer,language:c.language}],mode:"legacy",step:0,puzzle:card.id};
        storedMemory.coach=checkpoint;
      }
    }
    const rec=card&&answer===card.levels[c.language]?.[level]&&card.recordings?.[c.language]?.[level];
    const key=audioKey(answer,c.language,c.voice,rec);
    if(!rec)await generatedClip(answer,c.language,c.voice);
    else if(!await one("SELECT 1 FROM krampus_radio_audio WHERE key=$1",[key])){
      const row=await one("SELECT audio_data,content_type FROM voice_hints WHERE id=$1 AND room_id=$2",[rec,r.id]);
      if(!row)fail("Готовая запись удалена");
      await db.query("INSERT INTO krampus_radio_audio VALUES($1,$2,$3) ON CONFLICT DO NOTHING",[key,row.audio_data,row.content_type]);
    }
    const draft=await one(`INSERT INTO krampus_radio_draft(session_id,location_id,room_id,puzzle,epoch,revision,level,answer,audio_key,expires,question_key,table_reading,dialogue_observation,guide_memory,answer_language,question_text)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now()+$10*interval '1 second',$11,$12,$13,$14,$15,$16) RETURNING id,answer,level,expires,status`,
      [c.id,r.location_id,r.id,req.body.questionKey?(card?.id??null):c.puzzle,c.epoch,c.revision,level,answer,key,c.ttl,req.body.questionKey||null,reading??null,observation??null,req.body.questionKey?(storedMemory?.turns.at(-1)?.answer===answer?storedMemory:legacyGuide(card,null,req.body.question,answer,c.language)):null,c.language,req.body.question]);
    res.json(draft);
  });
  route("get","/:draft/audio","rooms:read",async(req,res,r)=>{
    const a=await one("SELECT a.* FROM krampus_radio_audio a JOIN krampus_radio_draft d ON d.audio_key=a.key WHERE d.id=$1 AND room_id=$2",[req.params.draft,r.id]);
    if(!a)fail("Запись не найдена",404);res.type(a.mime).send(Buffer.from(a.audio));
  });
  route("get","/:draft/status","rooms:read",async(req,res,r)=>{
    const d=await one("SELECT status,updated_at,accepted_at,started_at,finished_at FROM krampus_radio_draft WHERE id=$1 AND room_id=$2",[req.params.draft,r.id]);
    if(!d)fail("Карточка не найдена",404);
    if((["draft","queued","accepted"].includes(d.status)||(d.status==="error"&&d.accepted_at&&!d.started_at))&&!await one("SELECT 1 "+live,[req.params.draft]))d.status="expired";
    if(d.status==="started" && Date.now()-new Date(d.updated_at).getTime()>120000)d.status="unknown";
    res.json(d);
  });
  route("post","/:draft/reject","devices:command",async(req,res,r)=>{
    await db.query("UPDATE krampus_radio_draft SET status='rejected' WHERE id=$1 AND room_id=$2 AND status='draft'",[req.params.draft,r.id]);res.json({ok:true});
  });
  route("post","/:draft/send","devices:command",async(req,res,r)=>{
    await validateSensorReading(await one("SELECT id,room_id,session_id,table_reading FROM krampus_radio_draft WHERE id=$1 AND room_id=$2 AND status='draft'",[req.params.draft,r.id]));
    const d=await one(`UPDATE krampus_radio_draft SET status='queued',agent_id=(SELECT agent_id FROM devices WHERE room_id=$2 AND agent_id IS NOT NULL ORDER BY last_seen DESC NULLS LAST,id LIMIT 1)
      WHERE id=$1 AND room_id=$2 AND status='draft' AND EXISTS(SELECT 1 ${live}) RETURNING id`,[req.params.draft,r.id]);
    if(!d)fail("Карточка истекла или уже отправлена");
    await dispatch(r,d,res);
  });
  route("post","/:draft/repeat","devices:command",async(req,res,r)=>{
    const c=await context(r,id.parse(req.body.session));
    const previous=await one(`SELECT id,session_id,room_id,table_reading FROM krampus_radio_draft
      WHERE id=$1 AND room_id=$2 AND session_id=$3 AND epoch=$4 AND revision=$5 AND status='finished'`,
      [id.parse(req.params.draft),r.id,c.id,c.epoch,c.revision]);
    if(!previous)fail("Запись уже недоступна для этой игры.");
    await validateSensorReading(previous);
    // Each finished playback has one successor, even for simultaneous clicks.
    // Allocate a fresh agent command only after a failed or expired attempt.
    const d=await one(`INSERT INTO krampus_radio_draft(id,session_id,location_id,room_id,puzzle,epoch,revision,level,answer,audio_key,
      expires,status,agent_id,question_key,table_reading,dialogue_observation,guide_memory,answer_language,question_text)
      SELECT md5('repeat/'||d.id::text||'/'||(SELECT count(*) FROM krampus_radio_draft x WHERE x.session_id=d.session_id
        AND x.guide_memory->>'repeatOf'=d.id::text AND (x.status IN ('error','expired') OR (x.status IN ('queued','accepted') AND x.expires<=now()))))::uuid,
        d.session_id,d.location_id,d.room_id,d.puzzle,d.epoch,d.revision,d.level,d.answer,d.audio_key,
        now()+b.ttl*interval '1 second','queued',(SELECT agent_id FROM devices WHERE room_id=d.room_id AND agent_id IS NOT NULL ORDER BY last_seen DESC NULLS LAST,id LIMIT 1),
        (t.question->>'key')::uuid,d.table_reading,d.dialogue_observation,
        coalesce(d.guide_memory,'{}'::jsonb)||jsonb_build_object('repeatOf',d.id),d.answer_language,d.question_text
      FROM krampus_radio_draft d JOIN sessions s ON s.id=d.session_id AND s.status='RUNNING'
      JOIN krampus_radio_state t ON t.session_id=s.id AND d.epoch=t.epoch
      JOIN krampus_radio_book b ON b.game_id=s.game_id AND d.revision=b.revision
      WHERE d.id=$1 AND (t.question->>'key' IS NOT NULL OR t.puzzle=d.puzzle)
        AND NOT EXISTS(SELECT 1 FROM krampus_radio_draft x WHERE x.session_id=d.session_id AND
          (x.status='started' OR (x.status IN ('queued','accepted') AND x.expires>now()) OR (x.status='finished' AND x.created_at>d.created_at)))
      ON CONFLICT DO NOTHING RETURNING id`,[previous.id]);
    if(!d)fail("Запись уже повторяется или появилась новая подсказка.");
    await dispatch(r,d,res);
  });
  async function dispatch(r,d,res){
    const result=await roomAgentRequest(r.id,"krampus-radio",{id:d.id,room:r.id});
    if(!result.success)await db.query("UPDATE krampus_radio_draft SET status='error' WHERE id=$1 AND status='queued'",[d.id]);
    res.json({ok:result.success,id:d.id});
  }
  const agent="/agent-radio/:draft";
  app.get(agent+"/audio",agentDownloadAuth,wrap(async(req,res)=>{
    const a=await one("SELECT b.output_device,(SELECT audio FROM krampus_radio_audio WHERE key=d.audio_key) audio,(SELECT mime FROM krampus_radio_audio WHERE key=d.audio_key) mime "+live+" AND d.agent_id=$2 AND d.status='queued'",[req.params.draft,req.agentId]);
    if(!a)fail("Команда недоступна");res.type(a.mime).set("X-Audio-Device",encodeURIComponent(a.output_device||"")).send(Buffer.from(a.audio));
  }));
  app.post(agent+"/:event",agentDownloadAuth,wrap(async(req,res)=>{
    const transitions={claim:["queued","accepted"],start:["accepted","started"],finish:["started","finished"],error:[null,"error"]};
    const t=Object.hasOwn(transitions,req.params.event)&&transitions[req.params.event];
    if(!t)fail("Неизвестное событие",400);
    const sql=t[0]?"status=$4":"status IN ('queued','accepted','started')";
    const args=[req.params.draft,req.agentId,t[1],...(t[0]?[t[0]]:[])];
    const valid=["claim","start"].includes(req.params.event)?" AND EXISTS (SELECT 1 "+live+")":"";
    if(req.params.event==="start"){
      const scope=await one("SELECT id,room_id,session_id,table_reading FROM krampus_radio_draft WHERE id=$1 AND agent_id=$2",args.slice(0,2));
      if(!scope)fail("Команда недоступна");
      await validateSensorReading(scope);
      await context({id:scope.room_id},scope.session_id);
    }
    const stamp=({claim:",accepted_at=now()",start:",started_at=now()",finish:",finished_at=now()"})[req.params.event]||"";
    const row=await one("UPDATE krampus_radio_draft SET updated_at=now()"+stamp+",status=$3 WHERE id=$1 AND agent_id=$2 AND "+sql+valid+" RETURNING status",args);
    if(!row)fail("Команда истекла или уже принята");res.json(row);
  }));
}
