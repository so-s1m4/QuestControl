// Only affirmative player reports establish possession or hearing. An operator's
// suggestion to find an item, and a pull of the rope, do not establish possession.
export function ankhWasPlaced(sample){
  const current=sample?.success&&sample.result?.ok!==false&&sample.result?.stale===false&&sample.result?.values?.table4===0;
  return Boolean(current||sample?.events?.some(e=>e.key==="table4"&&(e.before_value===0||e.after_value===0)));
}

export function tileStage(book,question,sample){
  let stage=0;
  if(sample?.actions?.includes("pulledRope"))stage=1;
  if(sample?.actions?.includes("activatedMask"))stage=3;
  const reports=[...(book.dialogue??[]).filter(t=>t.role==="player").map(t=>t.text),question];
  for(const text of reports){
    for(const sentence of text.toLowerCase().split(/[.!;,]|\s+(?=(?:как|what|wie)\s)/u)){
      if(sentence.includes("?")||/\b(?:need to|have to|looking for|want to|müssen|suchen)\b/u.test(sentence)||/(?:^| )(?:не|нет|если|без|no|not|if|without|haven.t|didn.t|nicht|kein\w*|wenn|ohne|soll\w*)(?: |$)/u.test(sentence))continue;
      if(/(?:нашл|наш[её]л|получил|у нас|взял|положил|лежит на столе|placed|liegt auf dem tisch|found|got|have|haben|gefunden|bekommen)/u.test(sentence)
        && /(?:(?:^|\s)(?:анкх|анх|анг)(?:$|\s)|крест|ankh|looped cross|kreuz)/u.test(sentence))stage=Math.max(stage,2);
      if(/(?:потяну|gezogen|pulled)/u.test(sentence)&&/(?:вер[её]в|шнур|schnur|seil|cord|rope)/u.test(sentence))stage=Math.max(stage,1);
      if(/(?:услыш|слышал|gehört|gehoert|heard)/u.test(sentence)&&/(?:маск|заклин|mask|spruch|spell)/u.test(sentence))stage=Math.max(stage,4);
      if(/(?:нашл|наш[её]л|открыли|found|opened|gefunden|aufgeschlagen)/u.test(sentence)
        && /(?:книг|страниц|buch|seite|book|page)/u.test(sentence)&&/(?:рун|слов|заклин|rune|wort|spruch|spell|pattern)/u.test(sentence))stage=5;
    }
  }
  return Math.max(stage,ankhWasPlaced(sample)?2:0);
}

export function tileHint(book,question,language,sample,level=0,stage=tileStage(book,question,sample)){
  const card=book.cards.find(c=>c.id==="tiles");
  if(!card?.tileHints)return null;
  if(stage===0&&level>0){
    const detail=book.cards.find(c=>c.id==="ankh")?.guide?.[0]?.hint?.[language];
    if(detail)return detail;
  }
  return card.tileHints[stage]?.[language]??null;
}
