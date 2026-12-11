import {isFollowUp,matchingTranscript} from "./krampus-dialogue.js";

const clean=text=>matchingTranscript(text).toLowerCase().replace(/ё/g,"е").replace(/[^\p{L}\p{N}]+/gu," ").trim();
const yes=/^(?:да|ага|да уже|уже|уже выбрали|уже нашли|нашли|выбрали|ja|jo|jep|haben wir|schon gefunden|schon ausgewählt|yes|yep|we have|already did)$/u;
const already=/^(?:мы (?:это уже|уже это) сделали|das haben wir (?:schon|bereits) gemacht|we (?:already did that|have already done that))$/u;
const no=/^(?:нет|неа|еще нет|нет еще|nein|na|noch nicht|no|not yet)$/u;
const uncertainReport=/(?:^| )(?:не|нет|если|ли|kein\w*|nicht|wenn|ob|not|never|if|haven t|didn t)(?: |$)/u;

function remember(card,step,mode,previous,text,answer,language){
  const turn={text:text.slice(0,320),answer:answer.slice(0,350),language};
  return {puzzle:card.id,step,mode,turns:[...(previous?.turns??[]).slice(-1),turn]};
}
export function legacyGuide(card,previous,text,answer,language){
  if(!card?.guide?.length)return null;
  const prior=previous?.puzzle===card.id?previous:null;
  return remember(card,prior?.step??0,"legacy",prior,text,answer,language);
}

export async function interpretGuide(text,card,prior,evidence){
  if(!card?.guide?.length)return null;
  const phrase=clean(text);
  if(!phrase)return null;
  if(prior?.mode==="ask"){
    if(yes.test(phrase))return {done:prior.step};
    if(no.test(phrase))return {intent:"detail"};
  }
  if(prior?.mode==="hint"&&already.test(phrase))return {done:prior.step};
  if(isFollowUp(text))return {intent:"stuck"};
  // Keep the factual part of "We have the letters. What now?" separate from
  // the request. A standalone question or negated report proves no progress.
  const statement=text.split(/(?:[.!;,]\s*|\s+)(?=(?:что (?:теперь|дальше)|а (?:теперь|дальше)|what (?:now|next|do we)|was (?:nun|jetzt|machen wir)|wie geht|но (?:я|мы)|aber (?:ich|wir)|but (?:we|I))(?=\s|[?.!,]|$))/iu)[0];
  const reportWords=clean(statement);
  const hypothetical=/(?:^| )(?:можно|надо|нужно|хотим|собираемся|soll|sollen|würden|möchten|should|could|would|want to|need to|have to)(?: |$)/u.test(reportWords);
  const claim=/(?:^| )(?:уже|нашл[аи]|наш[её]л|нашли|есть|видим|получил[аи]?|выбрали|прочитали|выставили|услышали|собрали|потянули|вставили|открыли|haben|hab|ham|habe|gefunden|schon|bereits|gehört|ausgewählt|gelesen|eingestellt|already|found|got|have|picked|heard|read|set|opened|weighed|pulled|selected|matched|finished|inserted)(?: |$)/u.test(reportWords);
  const report=claim&&!statement.includes("?")&&!uncertainReport.test(reportWords)&&!hypothetical;

  const index=card.guide.findIndex(s=>Object.values(s.done).some(t=>clean(t)===clean(statement)));
  if(index>=0&&!text.trim().endsWith("?")&&!uncertainReport.test(reportWords))return {done:index};
  if(prior?.mode==="complete")return null;
  if(!prior&&(!report||phrase.split(" ").length<3))return null;
  try{
    const response=await fetch((process.env.KRAMPUS_WRITER_URL||"http://krampus-writer:8083")+"/guide",{
      method:"POST",headers:{"content-type":"application/json"},signal:AbortSignal.timeout(5500),
      body:JSON.stringify({question:text.slice(0,350),report:report?statement.slice(0,350):null,puzzle:card.name,steps:card.guide.map(s=>s.done),
        previous:prior?.turns??[],step:prior?.step??0,mode:prior?.mode??null,evidence})
    });
    if(!response.ok)return null;
    const result=await response.json();
    if(report&&Number.isInteger(result.done)&&card.guide[result.done])return {done:result.done};
    if(prior&&["stuck","detail"].includes(result.intent))return {intent:result.intent};
  }catch{/* The approved local hints remain available. */}
  return null;
}

export function guideReply(card,previous,decision,language,text){
  if(!decision||!card?.guide?.length)return null;
  const prior=previous?.puzzle===card.id?previous:null;
  let step=prior?.step??0;
  let mode="hint";
  if(Number.isInteger(decision.done)){
    step=Math.max(step,decision.done+1);
  }else if(decision.intent==="stuck"&&prior?.mode==="hint"){
    mode="ask";
  }else if(!prior&&decision.intent!=="start")return null;
  const stage=card.guide[step];
  if(!stage)mode="complete";
  const answer=stage?stage[mode][language]:card.guideEnd?.[language];
  if(!answer)return null;
  return {answer,memory:remember(card,step,mode,prior,text,answer,language)};
}
