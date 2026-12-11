// Normalize only the matching input. The operator still sees the ASR transcript verbatim.
const spokenGerman=new Map(Object.entries({
  sternderl:"sternbild",sterndln:"sternbild",sterndal:"sternbild",sternln:"sternbild",
  maskn:"maske",seiln:"seil",schnürl:"schnur",
  zogn:"gezogen",gzogn:"gezogen",losglassen:"losgelassen",
  gitterstaberl:"gitterstäbe",staberl:"stäbe",plattln:"plättchen",
  aufentisch:"auf dem tisch",aufm:"auf dem",aufn:"auf den",tischerl:"tisch",buchl:"buch",
  ned:"nicht",net:"nicht",nix:"nichts",nimmer:"nicht mehr",wia:"wie",wos:"was",
  samma:"sind wir",san:"sind",hamma:"haben wir",gemma:"gehen wir",jetza:"jetzt"
}));
export function matchingTranscript(text){
  return text.replace(/[\p{L}]+/gu,w=>spokenGerman.get(w.toLowerCase())??w)
    .replace(/(\b(?:sehe?|sehen|seh ma) (?:nur )?(?:ein|das) )kitter\b/giu,"$1Gitter");
}

const followUps=[
  /^(?:nein |na )?(?:ich sehe?|wir sehen|i seh) (?:da |hier |dort )?nichts (?:besonderes|besonders|besonder s)$/,
  /^(?:(?:но|ну|да|я|мы|так|всё|все|равно|ещё|еще|пока|вообще|ничего|это|до сих пор) )*не (?:понимаю|понимаем|понял[аи]?|понятно|выкупаю|выкупаем|догоняю)(?: (?:это|что делать|что делать дальше))?$/,
  /^(?:(?:ja|also|aber|ich|wir|i|des|das|es) )*(?:versteh(?:e|en)?|kapier(?:e|en)?|check(?:e|en)?|verstehs|checks)(?: (?:ich|i|wir|es|s|das|des|immer|noch|trotzdem|einfach|halt|überhaupt|gar|irgendwie|leider))* (?:nicht|nichts)(?: (?:was (?:ich|wir|i|ma) (?:jetzt |da )?(?:machen|tun) (?:soll|sollen|muss|müssen)|wie (?:das|es|des) (?:jetzt )?(?:geht|weitergeht)))?$/,
  /^(?:but |yeah |sorry )*(?:i|we) (?:still |really )?(?:don t|do not|can t|cannot) (?:understand(?: (?:it|that))?|get (?:it|that)|figure (?:it|that) out)$/,

  /^(?:und |also )?wir geht(?:s| s| es) (?:jetzt )?weiter$/,
  /^(?:und |also |jo |ja )*(?:wie (?:gehts|geht s|geht es) (?:da |jetzt )*weiter|was (?:mach ma|machen wir) (?:jetzt|als nächstes)|(?:i|ich|wir|mir|ma) (?:kenn mi|kennen uns|wissen|weiß|wiss ma|kommen|komm) (?:da |jetzt |grad )*(?:nicht mehr|nicht) (?:aus|weiter))$/,
  /^(?:und |okay |also |gut )*(?:jetzt|dann|was (?:nun|jetzt|dann)|wie (?:geht s|gehts|geht es) (?:jetzt )?weiter)$/,
  /^(?:etwas genauer(?: bitte)?|(?:kannst (?:du )?(?:uns )?)?(?:einen )?genaueren (?:hinweis|tipp)(?: geben)?)$/,
  /^(?:das )?(?:haben wir|ham wir) (?:doch |schon |bereits )+(?:gemacht|probiert|versucht)$/,
  /^(?:а |и |ну |хорошо )*(?:что (?:теперь|дальше)|дальше|можно (?:чуть )?(?:конкретнее|подробнее)|мы (?:это )?уже (?:сделали|пробовали))$/,
  /^(?:and |ok |okay |so )*(?:now what|what(?: s)? next|what now|then what|can you be more specific|we (?:already did|already tried) that)$/
];
export function isFollowUp(text) {
  const clean=matchingTranscript(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
  return followUps.some(pattern=>pattern.test(clean));
}

function topicDescriptions(book,withFollowUp) {
  const cards=book.map(card=>{
    const examples=(card.observations??[]).filter(row=>!row.contextOnly).flatMap(row=>row.clues).filter(clue=>clue.trim().split(/\s+/).length>=5);
    // Index what is visible. The later paragraphs also document outcomes and neighbouring mechanisms.
    const scene=card.scene?.split("\n")[0];
    if(scene)examples.unshift(scene);
    return {id:card.id,examples:[...new Set(examples.length?examples:[card.signs,card.difficulty])].slice(0,32)};
  });
  if(withFollowUp)cards.push({id:"@continue",examples:[
    "Den Hinweis haben wir schon ausprobiert. Kannst du es genauer erklären?",
    "What do you mean by that last hint? We need another clue.",
    "Мы уже попробовали то, что ты сказал. Подскажи немного конкретнее."
  ]});
  return cards;
}

function requestMatcher(route,body,timeout) {
  return fetch((process.env.KRAMPUS_WRITER_URL||"http://krampus-writer:8083")+route,{
    method:"POST",headers:{"content-type":"application/json"},signal:AbortSignal.timeout(timeout),
    body:JSON.stringify(body)
  });
}

export async function prepareRadioTopics(db) {
  const {rows}=await db.query(`SELECT b.cards FROM krampus_radio_book b JOIN games g ON g.id=b.game_id
    JOIN rooms r ON r.id=g.room_id JOIN krampus_radio_location l ON l.location_id=r.location_id AND l.enabled`);
  for(const book of rows){
    const response=await requestMatcher("/topics/prepare",{cards:topicDescriptions(book.cards,true)},45000);
    if(!response.ok)throw Error("Topic preparation failed: "+response.status);
    await response.json();
  }
}

export async function inferTopic(text, book, previous) {
  // Semantic similarity suggests a topic only. It cannot establish that an action took place.
  try {
    const response=await requestMatcher("/topic",{question:text,cards:topicDescriptions(book,Boolean(previous))},6500);
    if(response.ok){
      const {id}=await response.json();
      if(previous&&id==="@continue")return {card:previous,followUp:true,reason:"Команда уточняет предыдущую подсказку."};
      const card=book.find(card=>card.id===id);
      if(card)return {card,reason:"Вопрос похож по смыслу на описание игроков в карточке загадки."};
    }
  } catch { /* An uncertain or unavailable matcher leads to the ordinary clarification. */ }
}

export function nextObservationHint(card,index,language,level,clarification) {
  const row=card.observations?.[index],next=row?.next;
  if(!next?.[language])return clarification;
  if(level===1&&row.follow?.[language])return row.follow[language];
  // Some recorded action branches start with this exact approved observation.
  const branch=card.sensorHints?.find(rule=>rule.levels[language]?.[0]===next[language]);
  return branch?.levels[language]?.[level]??clarification;
}

// The local matcher classifies a turn. Only the API may select approved speech.
export async function conversationIntent(question,context){
  try{
    const response=await requestMatcher("/conversation",{question,...context},4000);
    if(response.ok)return await response.json();
  }catch{/* Explicit observations and approved hints also work offline. */}
  return {};
}
