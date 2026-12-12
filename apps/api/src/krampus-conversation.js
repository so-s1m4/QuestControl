import {isFollowUp,matchingTranscript} from "./krampus-dialogue.js";
import {tableReport} from "./krampus-table.js";

const plain=text=>matchingTranscript(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
const shortReply=/^(?:ja|jo|yes|yep|да|ага|уже|нет|ничего|ничего особенного|nein|na|nichts|noch nicht|no|not yet|nothing|nothing special|i (?:see|saw) nothing(?: special)?|мы уже пробовали|уже пробовали|already tried|we tried that|haben wir schon probiert)$/u;
export const conversationalReply=text=>isFollowUp(text)||shortReply.test(plain(text));

export async function liveDialogue(db,session){
  const {rows}=await db.query(`SELECT role,original,text,language,puzzle,level,delivery,at,coach FROM (
    SELECT 'player' AS role,original,coalesce(corrected,original) AS text,language,null::text AS puzzle,
      null::int AS level,kind AS delivery,received_at AS at,question_key AS id,null::jsonb AS coach
    FROM krampus_radio_utterance WHERE session_id=$1
    UNION ALL
    SELECT 'krampus',null,answer,answer_language,puzzle,level,
      CASE WHEN status='error' THEN 'interrupted' ELSE status END,started_at,id,guide_memory->'coach'
    FROM krampus_radio_draft WHERE session_id=$1 AND started_at IS NOT NULL AND guide_memory->>'repeatOf' IS NULL
  ) t ORDER BY at,id`,[session]);
  return rows;
}

// Confirmations concern the last thing said aloud. Inventory belongs to the whole game.
export function dialogueState(turns){
  let last=null,inventory=0,topic=null;
  for(const turn of turns){
    if(turn.role==="krampus"){last=turn;topic=turn.puzzle;continue;}
    inventory|=tableReport(matchingTranscript(turn.text),topic);
  }
  return {last,inventory};
}

export function gridStep(card,text,prior,language,manualLevel){
  if(card?.id!=="grid")return null;
  const words=plain(text);
  const passage=/(?:angefangen|begonnen|gestartet|am anfang|just started|только начал)/u.test(words);
  const sees=/\b(?:sehe?|sehen) (?:nur (?:ein|das) gitter|(?:ein|das) gitter und sonst nichts)\b/u.test(words);
  const inspected=/(?:unten rechts|rechts unten|bottom right|справа внизу|правый нижний)/u.test(words)
    && /(?:geschaut|gesehen|geprüft|angeschaut|untersucht|looked|checked|осмотр|посмотр|провер)/u.test(words)
    && !/(?:nicht|noch nicht|haven t|didn t|не смотр|не провер)/u.test(words);
  const continuing=prior?.puzzle===card.id&&conversationalReply(text);
  if(!passage&&!sees&&!inspected&&!continuing)return null;
  const previous=prior?.puzzle===card.id?prior.level:-1;
  const level=manualLevel??Math.min(2,Math.max(inspected?2:sees?1:0,previous+(continuing||sees?1:0)));
  const answer=inspected&&previous===2&&manualLevel===undefined?card.guide?.[0]?.hint?.[language]??card.levels[language]?.[level]:card.levels[language]?.[level];
  return answer?{level,answer,reason:inspected?"Команда сообщила, что уже осмотрела правую нижнюю часть решётки.":
    continuing?"Команда отвечает на предыдущую подсказку о решётке.":sees?"Игрок уже видит решётку.":"Команда ищет проход в начале игры."}:null;
}

export function continuedHint(card,text,previous,language,manualLevel){
  if(!card||previous?.puzzle!==card.id||!conversationalReply(text)||card.id==="ritual-table"
    ||previous.guide_memory?.mode==="ask"||previous.observation>=0||previous.dialogue_observation>=0&&previous.dialogue_observation!=null)return null;
  const levels=card.levels[language];
  if(!levels||previous.level<0)return null;
  // Only advance a known stock line. A manually rewritten question can have a different meaning.
  const stock=Object.values(card.levels).some(lines=>lines.includes(previous.answer));
  if(!stock)return null;
  const level=manualLevel??Math.min(2,previous.level+1);
  if(level===previous.level&&manualLevel===undefined)return null;
  return {answer:levels[level],level,reason:"Команда отвечает на уже выданную подсказку «"+previous.answer+"»."};
}
