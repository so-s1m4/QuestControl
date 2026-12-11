import {guideReply,interpretGuide,legacyGuide} from "./krampus-guide.js";
import voiceProfile from "./krampus-voice.json" with {type:"json"};
import { access, readFile } from "node:fs/promises";
import {tableItems,tableReading,tableReadingKey,tableAdvice,tableReport,reportedTableHint} from "./krampus-table.js";
import {sensorValue,matchingRule,hintReading} from "./krampus-sensor-hints.js";
import {observeKrampus} from "./krampus-progress.js";
import {matchingTranscript,inferTopic,isFollowUp,nextObservationHint} from "./krampus-dialogue.js";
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
  guideEnd:translated.optional(),guide:z.array(z.object({done:translated,ask:translated,hint:translated})).min(1).max(16).optional(),
  scene:z.string().max(2500).optional(),placementHint:translated.optional(),
  sensorHints:z.array(z.object({when:z.array(z.tuple([z.string().max(40),z.union([z.number(),z.string().max(20)])])).min(1).max(10),reason:phrase,levels:z.object({ru:levels,de:levels,en:levels.optional()})})).max(32).optional(),
  sensor:z.object({key:z.string().regex(/^[A-Za-z0-9_]{1,60}$/),value:z.union([z.number(),z.boolean(),z.string().max(80)])}).optional(),
  observations:z.array(z.object({clues:z.array(phrase).min(1).max(40),hintLevel:z.number().int().min(0).max(2).optional(),
    contextOnly:z.boolean().optional(),ask:translated.optional(),replies:z.array(phrase).max(30).optional(),next:translated.optional(),follow:translated.optional(),afterSensor:z.array(z.string().max(40)).max(10).optional()})).max(30).optional(),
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
  return book.filter(card=>observations(card,words).some(row=>!row.contextOnly)||[...card.keywords,...card.name.split("·")].some(term=>{
    const key=normalize(term);
    if(key==="buch")return words.some(word=>/^buch(?:es|s|seit\w*|deckel)?$/u.test(word));
    return key && (key.includes(" ")?normalize(text).includes(key):words.some(word=>word.startsWith(key)));
  }));
}
// Two independent terms in a graded scene description can support a tentative
// first hint. Never infer a completed action from uncertain audio.
function tentativeScene(text,cards){
  const words=tokens(matchingTranscript(text));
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
async function resolveTopic(text,book,previous){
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
  if(memory&&lastCard?.guide?.length){
    const matches=questionTopic(focused,book.cards);
    if(!matches.length||matches.every(c=>c.id===lastCard.id)){
      const decision=await interpretGuide(focused,lastCard,memory,previous.table_reading??null);
      if(decision)return {card:lastCard,followUp:!Number.isInteger(decision.done),decision};
    }
  }
  const matches=questionTopic(focused,book.cards);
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
  if(isFollowUp(text))return {card:book.cards.find(card=>card.id===previous?.puzzle),followUp:true,reason:"Команда продолжила предыдущий вопрос."};
  if(tokens(text).length>=3){
    const inferred=await inferTopic(focused,book.cards,book.cards.find(card=>card.id===previous?.puzzle));
    if(inferred)return inferred;
  }
  return {};
}
function ordinaryHelp(text,book=[]){
  if(urgent.test(text)||personInjury(text))return false;
  text=text.trim().replace(/^(?:hallo|hey|привет|здравствуйте)[\s,.!]+/iu,"").replace(/(?:[, ]+пожалуйста|[, ]+bitte)[.!? ]*$/iu,"").replace(/^(?:пожалуйста|bitte)[, ]+/iu,"");
  if(/^(?:(?:we|i) need help|help (?:us|me)) (?:with|finding) /i.test(text))return true;
  const followup=text.match(/^(?:wir brauchen hilfe|ich brauche hilfe|нам нужна помощь|помогите(?: нам)?)[\s,.:;!?–—-]+((?:wie|was|wo|welch\w*|wir|ich|как|что|где|мы|я)\s+.+)$/iu);
  if(followup&&questionTopic(followup[1],book).length)return true;
  return /^(?:(?:нам |мне )?нужна помощь|помогите(?: нам| мне)?|(?:wir brauchen |ich brauche )?hilfe)[.!? ]*$/iu.test(text.trim())
    || /^(?:помогите (?:нам |мне )?с |(?:нам |мне )?нужна помощь с |(?:wir brauchen |ich brauche )?hilfe (?:bei|mit) )/iu.test(text.trim());
}
const audioKey=(text,language,voice,recording)=>digest(JSON.stringify([text,language,voice,recording?"espeak-winter-1":voiceProfile.version,recording||null]));
const phraseFile=key=>new URL("./krampus-phrases/"+key+".mp3",import.meta.url);
const root="/rooms/:id/krampus-radio";
const live=`FROM krampus_radio_draft d JOIN sessions s ON s.id=d.session_id AND s.room_id=d.room_id
 JOIN rooms r ON r.id=s.room_id AND r.location_id=d.location_id
 JOIN krampus_radio_location l ON l.location_id=r.location_id AND l.enabled
 JOIN krampus_radio_state t ON t.session_id=s.id AND t.epoch=d.epoch AND ((d.question_key IS NULL AND t.puzzle=d.puzzle) OR d.question_key::text=(t.question->>'key'))
 JOIN krampus_radio_book b ON b.game_id=s.game_id AND b.revision=d.revision
 WHERE d.id=$1 AND s.status='RUNNING' AND d.expires>now()`;
export function registerRadio({app,db,auth,permit,allowedRoom,agentDownloadAuth,roomAgentRequest,io,verifyOperator,radioSecret=crypto.randomBytes(32)}){
  const sign=value=>crypto.createHmac("sha256",radioSecret).update(value).digest("hex");
  function demoTurn(book,card,level,observation,inventory=0,memory=null){
    const data=[book.cards.indexOf(card),level,observation,Date.now(),inventory,Buffer.from(JSON.stringify(memory)).toString("base64url")].join(".");
    return data+"."+sign(["demo",book.game_id,book.revision,data].join("/"));
  }
  function previousDemoTurn(book,token){
    if(!token)return null;
    const parts=token.split(".");
    const signature=parts.pop();
    const data=parts.join(".");
    const [index,level,observation,at,inventory,encoded]=parts;
    if(signature!==sign(["demo",book.game_id,book.revision,data].join("/"))||Date.now()-Number(at)>300000)return null;
    const card=book.cards[Number(index)];
    if(card&&level==="-1")return {asked:card.observations?.[Number(observation)]?.ask?.ru};
    return card?{puzzle:card.id,level:Number(level),observation:Number(observation),inventory:Number(inventory)||0,guide_memory:encoded?JSON.parse(Buffer.from(encoded,"base64url").toString()):null}:null;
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
    const row=await one(`SELECT s.id,s.game_id,b.*,t.puzzle,t.epoch,t.question,t.automatic FROM sessions s
      JOIN rooms r ON r.id=s.room_id JOIN krampus_radio_location l ON l.location_id=r.location_id AND l.enabled
      JOIN krampus_radio_book b ON b.game_id=s.game_id LEFT JOIN krampus_radio_state t ON t.session_id=s.id
      WHERE s.room_id=$1 AND s.id=$2 AND s.status='RUNNING'`,[room.id,id.parse(sid)]);
    if(!row)fail("Сессия закончилась или рация выключена");
    if(refresh && row.automatic!==false && row.cards.some(card=>card.sensor)){
      const response=await roomAgentRequest(room.id,"krampus",{operation:"sensors"});
      const values=response.success&&!response.result?.stale?response.result?.values:null;
      const matches=row.cards.filter(card=>values&&card.sensor&&values[card.sensor.key]===card.sensor.value);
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
    const timeout=(op==="speak"||op==="frost")?55000:25000;
    const response=await fetch((process.env.KRAMPUS_SPEECH_URL||"http://krampus-speech:8082")+"/"+op+"/"+lang,
      {method:"POST",body:data,signal:AbortSignal.timeout(timeout)});
    if(!response.ok)fail("Не удалось обработать звук",503);
    return response;
  }
  async function generatedClip(answer,language,voice){
    const key=audioKey(answer,language,voice,null);
    const cached=await one("SELECT audio FROM krampus_radio_audio WHERE key=$1",[key]);
    if(cached)return Buffer.from(cached.audio);
    let bytes;
    try{bytes=await readFile(phraseFile(key));}
    catch(error){
      if(error.code!=="ENOENT")throw error;
      bytes=Buffer.from(await (await speech(voice==="frost"?"frost":"speak",language,answer)).arrayBuffer());
    }
    const inserted=await one("INSERT INTO krampus_radio_audio VALUES($1,$2,'audio/mpeg') ON CONFLICT DO NOTHING RETURNING key",[key,bytes]);
    if(inserted)return bytes;
    return Buffer.from((await one("SELECT audio FROM krampus_radio_audio WHERE key=$1",[key])).audio);
  }
  app.get("/krampus-radio/demo/voice/:lang",wrap(async(req,res)=>{
    const lang=z.enum(["de","en","ru"]).parse(req.params.lang);
    const voice=z.enum(["winter","frost"]).default("winter").parse(req.query.voice);
    res.type("audio/mpeg").send(await readFile(phraseFile(audioKey(voiceProfile.samples[lang],lang,voice,null))));
  }));
  route("get","/book","rooms:read",async(req,res,room)=>{
    const book=await one(`SELECT b.*,l.enabled FROM games g JOIN krampus_radio_book b ON b.game_id=g.id
      JOIN krampus_radio_location l ON l.location_id=$2 WHERE g.room_id=$1 ORDER BY g.id LIMIT 1`,[room.id,room.location_id]);
    res.json(book||null);
  });
  route("put","/book","rooms:manage",async(req,res,room)=>{
    const b=z.object({game_id:id,language:z.enum(["ru","de"]),ttl:z.number().int().min(15).max(600),
      voice:z.enum(["winter","frost"]),writer:z.enum(["qwen","book"]).default("qwen"),microphone:z.enum(["phone","operator"]).default("phone"),output_device:z.string().max(120).default(""),cards,enabled:z.boolean(),revision:z.number().int()}).parse(req.body);
    const saved=await one(`WITH changed AS (UPDATE krampus_radio_book b SET language=$3,ttl=$4,cards=$5,revision=revision+1,voice=$9,microphone=$10,output_device=$11,writer=$12
      FROM games g WHERE b.game_id=$1 AND g.id=b.game_id AND g.room_id=$2 AND b.revision=$7 RETURNING b.game_id)
      UPDATE krampus_radio_location SET enabled=$6 WHERE location_id=$8 AND EXISTS(SELECT 1 FROM changed) RETURNING enabled`,
      [b.game_id,room.id,b.language,b.ttl,JSON.stringify(b.cards),b.enabled,b.revision,room.location_id,b.voice,b.microphone,b.output_device,b.writer]);
    if(!saved)fail("Настройки изменились, обновите страницу");res.json(saved);
  });
  route("get","/session/:sid","rooms:read",async(req,res,r)=>{
    const state=await context(r,req.params.sid);
    const history=await db.query("SELECT action,observed_at FROM krampus_radio_action WHERE session_id=$1 ORDER BY observed_at,action",[state.id]);
    res.json({...state,actions:history.rows});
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
      ON CONFLICT(session_id) DO UPDATE SET ticket_hash=excluded.ticket_hash,listen_nonce=excluded.listen_nonce,ticket_until=excluded.ticket_until,question=null`,[c.id,digest(ticket),nonce]);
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
      ticket_until=now()+interval '50 seconds',question='{"phase":"recording"}'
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
          void db.query("UPDATE krampus_radio_state SET ticket_hash=null,question=null WHERE session_id=$1 AND ticket_hash=$2 AND question->>'phase'='recording'",[sid,digest(ticket)]).catch(()=>{});
        }
      });
    });
  }
  app.post("/krampus-radio/recording",wrap(async(req,res)=>{
    const ticket=z.string().regex(/^[0-9a-f]{48}$/).parse(req.body.ticket);
    const row=await one(`UPDATE krampus_radio_state t SET question='{"phase":"recording"}'
      FROM sessions s WHERE s.id=t.session_id AND s.status='RUNNING' AND ticket_hash=$1 AND ticket_until>now() RETURNING s.id`,[digest(ticket)]);
    if(!row)fail("Запрос закрыт",410);res.json({ok:true});
  }));
  // The public demo only reads the hint book. Bound its use of the shared recognizer.
  let demoBusy=false;
  const demoRequests=[];
  app.post("/krampus-radio/demo/question",wrap(async(req,res)=>{
    res.set("Cache-Control","no-store");
    const {data,previous}=z.object({data:z.string().min(4).max(640344).regex(/^[A-Za-z0-9+/]+={0,2}$/),
      previous:z.string().max(12000).nullish()}).parse(req.body);
    const now=Date.now();
    while(demoRequests.length && demoRequests[0].at<=now-60000)demoRequests.shift();
    if(demoBusy || demoRequests.length>=20 || demoRequests.filter(item=>item.ip===req.ip).length>=8)
      fail("DEMO_BUSY",429);
    demoBusy=true;
    demoRequests.push({ip:req.ip,at:now});
    try{
      const book=await one(`SELECT b.cards,b.voice,b.revision,b.writer,b.game_id FROM krampus_radio_book b JOIN games g ON g.id=b.game_id
        JOIN rooms r ON r.id=g.room_id JOIN krampus_radio_location l ON l.location_id=r.location_id AND l.enabled
        WHERE lower(r.name)='krampus house' ORDER BY g.id LIMIT 1`);
      if(!book)fail("DEMO_UNAVAILABLE",503);
      const {text,unclear,language}=await (await speech("hear-pcm","auto",Buffer.from(data,"base64"))).json();
      const kind=classify(text,book.cards);
      if(kind==="fault" || (kind==="help"&&!ordinaryHelp(text,book.cards)))
        return res.json({text,language,kind,answer:null});
      const acousticGuess=language==="de"?heardCeilingStars(text,book.cards):null;
      const tentative=acousticGuess||(unclear&&language&&text.trim()?tentativeScene(text,book.cards):null);
      const prior=previousDemoTurn(book,previous);
      const continuation=prior?.puzzle&&isFollowUp(text);
      if(!language || !text.trim() || (unclear&&!tentative&&!continuation))return res.json({text,language,kind:"unclear",answer:null,context:previousDemoTurn(book,previous)?previous:null});
      const {card,followUp,prompt,anchor,row,inventory,decision}=tentative?{card:tentative}:await resolveTopic(text,book,prior);
      const same=card&&prior?.puzzle===card.id;
      const reports=card&&!tentative?reportedObservations(card,text):[];
      if(card&&row)reports.unshift(row);
      const level=tentative?1:Math.max(same?Math.min(2,prior.level+(followUp?1:0)):0,observedLevel(reports),gridObservationLevel(card,text));
      const mentioned=(same?prior.inventory:0)|(inventory??0);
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
      const intent=decision??(!tentative&&!followUp&&!inventory&&card?await interpretGuide(text,card,priorGuide,null):null);
      const useGuide=Number.isInteger(intent?.done)||priorGuide?.mode!=="legacy"||answer===clarification[language];
      const firstStep=!same&&!tentative&&!report&&!level&&card?.id!=="ritual-table"&&!card?.recordings?.[language]?.[0];
      const guided=!tentative&&!gridObservationLevel(card,text)&&(!report||Number.isInteger(intent?.done))&&useGuide?guideReply(card,priorGuide,intent??(firstStep?{intent:"start"}:null),language,text):null;
      if(guided)answer=guided.answer;
      const memory=guided?.memory??legacyGuide(card,priorGuide,text,answer,language);
      // Audio comes only from the server-selected hint. The demo has no room command.
      const audio=await generatedClip(answer,language,book.voice).then(bytes=>"data:audio/mpeg;base64,"+bytes.toString("base64")).catch(()=>null);
      const hint=card&&answer!==clarification[language];
      res.json({text,language,audio,kind:hint?"hint":"clarification",answer,
        context:hint?demoTurn(book,card,report?0:level,observation,mentioned,memory):anchor&&row?demoTurn(book,anchor,-1,anchor.observations.indexOf(row)):prior?previous:null});
    }finally{demoBusy=false;}
  }));
  app.post("/krampus-radio/question",wrap(async(req,res)=>{
    const {ticket,data}=z.object({ticket:z.string().regex(/^[0-9a-f]{48}$/),data:z.string().min(4).max(2000000)}).parse(req.body);
    const slot=await one(`UPDATE krampus_radio_state t SET ticket_hash=null,question='{"phase":"processing"}' FROM sessions s JOIN rooms r ON r.id=s.room_id
      JOIN krampus_radio_location l ON l.location_id=r.location_id AND l.enabled JOIN krampus_radio_book b ON b.game_id=s.game_id
      WHERE s.id=t.session_id AND s.status='RUNNING' AND t.ticket_hash=$1 AND t.ticket_until>now()
      RETURNING s.id,t.epoch,t.ticket_until,b.language,b.cards`,[digest(ticket)]);
    if(!slot)fail("Запрос закрыт. Попросите оператора открыть новый.",410);
    const start=Date.now();
    let q;
    try{q=await (await speech("hear","auto",Buffer.from(data,"base64"))).json();}
    catch{q={text:"",unclear:true,error:"Распознавание недоступно"};}
    const kind=classify(q.text,slot.cards);
    const stored=await one(`UPDATE krampus_radio_state SET question=$4 WHERE session_id=$1 AND epoch=$2 AND ticket_hash IS NULL AND date_trunc('milliseconds',ticket_until)=$3 AND EXISTS (SELECT 1 FROM sessions s JOIN rooms r ON r.id=s.room_id JOIN krampus_radio_location l ON l.location_id=r.location_id AND l.enabled WHERE s.id=$1 AND s.status='RUNNING') RETURNING session_id`,
      [slot.id,slot.epoch,slot.ticket_until,JSON.stringify({...q,kind:kind==="help"&&ordinaryHelp(q.text,slot.cards)?"assistance":kind==="fault"||kind==="help"?kind:q.unclear?"unclear":"question",ms:Date.now()-start,key:crypto.randomUUID()})]);
    if(!stored)fail("Запись закрыта из-за смены этапа или сессии",410);
    res.json({ok:true});
  }));
  async function readSensors(roomId,sessionId){
    const sample=await roomAgentRequest(roomId,"krampus",{operation:"sensors"});
    await observeKrampus(db,roomId,sessionId,sample);
    const history=await db.query("SELECT action FROM krampus_radio_action WHERE session_id=$1",[sessionId]);
    return {...sample,actions:history.rows.map(row=>row.action)};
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
    const v=z.object({session:id,puzzle:phrase.nullable().optional(),questionKey:id.optional(),epoch:z.number().int(),question:phrase,level:z.number().int().min(0).max(2).optional(),answer:phrase.optional()}).parse(req.body);
    const c=await context(r,v.session);
    if(c.epoch!==v.epoch)fail("Загадка изменилась");
    const kind=classify(v.question,c.cards);
    if(kind==="fault" || (kind==="help"&&!ordinaryHelp(v.question,c.cards)))fail("Нужно вмешательство оператора");
    let card;
    let reading,reason,previous,followUp,prompt,row,inventory,decision;
    if(v.questionKey){
      if(c.question?.key!==v.questionKey)fail("Вопрос команды изменился");
      if(["en","ru","de"].includes(c.question.language))c.language=c.question.language;
      previous=await one(`SELECT puzzle,level,guide_memory,dialogue_observation,table_reading,CASE WHEN puzzle IS NULL THEN answer END AS asked FROM krampus_radio_draft WHERE session_id=$1 AND epoch=$2 AND revision=$3
        AND started_at>now()-interval '5 minutes' ORDER BY started_at DESC LIMIT 1`,[c.id,c.epoch,c.revision]);
      ({card,followUp,reason,prompt,row,inventory,decision}=await resolveTopic(v.question,c,previous));
      if(!card&&followUp&&!previous&&c.puzzle){
        card=c.cards.find(x=>x.id===c.puzzle);
        reason=c.automatic?"Использован текущий этап игры.":"Использован этап, выбранный оператором.";
      }
      if(!card&&!prompt&&!questionTopic(v.question,c.cards).length&&c.puzzle==="ritual-table")card=c.cards.find(x=>x.id===c.puzzle);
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
    const sample=await readSensors(r.id,c.id);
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
      else if(!bits&&inventory)fixedAnswer=reportedTableHint(inventory,c.language,card,0);
      else if(bits||card.id==="ritual-table"&&!row?.next&&!reportedObservations(card,v.question).some(row=>row.next))fixedAnswer=advice.answer;
    }
    const index=matchingRule(card,sample);
    const rule=card.sensorHints?.[index];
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
    if(v.questionKey&&!confirmed&&!gridObservationLevel(card,v.question)&&(!fixedAnswer||Number.isInteger(decision?.done)&&!withTable)&&!rule&&!inventory&&v.level===undefined){
      const memory=previous?.puzzle===card.id?previous.guide_memory:null;
      const intent=decision??await interpretGuide(v.question,card,memory,reason??reading);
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
    const {answer,level,c,card,reason,reading,fixed}=await proposal(req,r);
    const topic={topicId:card?.id??null,clarifying:!card,reason,tableReading:reading};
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
    const {c,card,answer,level,reading,observation,memory}=await proposal(req,r);
    const rec=card&&answer===card.levels[c.language]?.[level]&&card.recordings?.[c.language]?.[level];
    const key=audioKey(answer,c.language,c.voice,rec);
    if(!rec)await generatedClip(answer,c.language,c.voice);
    else if(!await one("SELECT 1 FROM krampus_radio_audio WHERE key=$1",[key])){
      const row=await one("SELECT audio_data,content_type FROM voice_hints WHERE id=$1 AND room_id=$2",[rec,r.id]);
      if(!row)fail("Готовая запись удалена");
      await db.query("INSERT INTO krampus_radio_audio VALUES($1,$2,$3) ON CONFLICT DO NOTHING",[key,row.audio_data,row.content_type]);
    }
    const draft=await one(`INSERT INTO krampus_radio_draft(session_id,location_id,room_id,puzzle,epoch,revision,level,answer,audio_key,expires,question_key,table_reading,dialogue_observation,guide_memory)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now()+$10*interval '1 second',$11,$12,$13,$14) RETURNING id,answer,level,expires,status`,
      [c.id,r.location_id,r.id,req.body.questionKey?(card?.id??null):c.puzzle,c.epoch,c.revision,level,answer,key,c.ttl,req.body.questionKey||null,reading??null,observation??null,req.body.questionKey?(memory?.turns.at(-1)?.answer===answer?memory:legacyGuide(card,null,req.body.question,answer,c.language)):null]);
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
    const result=await roomAgentRequest(r.id,"krampus-radio",{id:d.id,room:r.id});
    if(!result.success)await db.query("UPDATE krampus_radio_draft SET status='error' WHERE id=$1 AND status='queued'",[d.id]);
    res.json({ok:result.success});
  });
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
