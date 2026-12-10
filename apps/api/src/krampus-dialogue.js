const followUps=[
  /^(?:und |okay |also |gut )*(?:jetzt|dann|was (?:nun|jetzt|dann)|wie (?:geht s|gehts|geht es) (?:jetzt )?weiter)$/,
  /^(?:etwas genauer(?: bitte)?|(?:kannst (?:du )?(?:uns )?)?(?:einen )?genaueren (?:hinweis|tipp)(?: geben)?)$/,
  /^(?:das )?(?:haben wir|ham wir) (?:doch |schon |bereits )+(?:gemacht|probiert|versucht)$/,
  /^(?:а |и |ну |хорошо )*(?:что (?:теперь|дальше)|дальше|можно (?:чуть )?(?:конкретнее|подробнее)|мы (?:это )?уже (?:сделали|пробовали))$/,
  /^(?:and |ok |okay |so )*(?:now what|what(?: s)? next|what now|then what|can you be more specific|we (?:already did|already tried) that)$/
];
export function isFollowUp(text) {
  const clean=text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
  return followUps.some(pattern=>pattern.test(clean));
}

export async function inferTopic(text, book, previous) {
  // Semantic similarity suggests a topic only. It cannot establish that an action took place.
  const cards=book.map(card=>{
    const examples=(card.observations??[]).flatMap(row=>row.clues).filter(clue=>clue.trim().split(/\s+/).length>=5);
    return {id:card.id,examples:(examples.length?examples:[card.signs,card.difficulty]).slice(0,8)};
  });
  if(previous)cards.push({id:"@continue",examples:[
    "Den Hinweis haben wir schon ausprobiert. Kannst du es genauer erklären?",
    "What do you mean by that last hint? We need another clue.",
    "Мы уже попробовали то, что ты сказал. Подскажи немного конкретнее."
  ]});
  try {
    const response=await fetch((process.env.KRAMPUS_WRITER_URL||"http://krampus-writer:8083")+"/topic",{
      method:"POST",headers:{"content-type":"application/json"},signal:AbortSignal.timeout(2200),
      body:JSON.stringify({question:text,cards})
    });
    if(response.ok){
      const {id}=await response.json();
      if(previous&&id==="@continue")return {card:previous,followUp:true,reason:"Команда уточняет предыдущую подсказку."};
      const card=book.find(card=>card.id===id);
      if(card)return {card,reason:"Вопрос похож по смыслу на описание игроков в карточке загадки."};
    }
  } catch { /* An uncertain or unavailable matcher leads to the ordinary clarification. */ }
}

export function nextObservationHint(card,index,language,level,clarification) {
  const next=card.observations?.[index]?.next;
  if(!next?.[language])return clarification;
  // Some recorded action branches start with this exact approved observation.
  const branch=card.sensorHints?.find(rule=>rule.levels[language]?.[0]===next[language]);
  return branch?.levels[language]?.[level]??clarification;
}
