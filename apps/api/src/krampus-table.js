// The Arduino publishes the five reed switches in this order. LOW means occupied.
export const tableItems=[
  {card:"crystal",ru:"кристалл",de:"Kristall",en:"crystal",words:/^(?:кристалл?(?:а|у|ом|ы)?|crystals?|kristall(?:e|en)?)$/u},
  {card:"book",ru:"книга",de:"Buch",en:"book",words:/^(?:книг(?:а|и|у|е|ой)|books?|buch|bücher)$/u},
  {card:"cup",ru:"кубок",de:"Kelch",en:"goblet",words:/^(?:куб(?:ок|к[аиуе])|чаш[ауи]|goblets?|cups?|chalices?|kelch(?:e|en)?|pokal)$/u},
  {card:"knife",ru:"нож",de:"Messer",en:"knife",words:/^(?:нож(?:и|а|ом)?|knife|knives|messer)$/u},
  {card:"ankh",ru:"анкх",de:"Ankh",en:"ankh",words:/^(?:анкх(?:а|ом)?|крест(?:ик|а)?|ankh|cross|kreuz)$/u}
];

// Only a list or affirmative inventory statement supplies evidence. A question
// about a missing prop must still go through ordinary puzzle resolution.
const inventoryWords=new Set(("а и ещё еще также вот там здесь уже пока только точно кажется мы я у нас меня на столе стол лежит лежат стоят стоит есть вижу видим нашли поставили положили " +
  "and also another one a an the there here on table ritual we i can see have found put placed already now only is are " +
  "und auch noch ein eine einen einem das der die den dem auf am tisch ritualtisch liegt liegen steht stehen haben wir ich sehe sehen hier schon nur gefunden").split(" "));

export function tableReport(text,previousPuzzle){
  const words=text.toLowerCase().match(/[\p{L}]+/gu)??[];
  if(text.includes("?")||!(previousPuzzle==="ritual-table"||words.some(w=>["столе","table","tisch","ritualtisch"].includes(w))))return 0;
  // ASR sometimes attaches Austrian "a" (ein) to the following noun.
  // Interpret these readings only inside an affirmative table inventory.
  const joinedArticle={abuch:"buch",akristall:"kristall",amesser:"messer",akelch:"kelch",akech:"kelch",kilch:"kelch"};
  let mask=0;
  for(const part of words){
    const word=Object.hasOwn(joinedArticle,part)?joinedArticle[part]:part;
    const index=tableItems.findIndex(item=>item.words.test(word));
    if(index>=0)mask|=1<<index;
    else if(!inventoryWords.has(word))return 0;
  }
  return mask;
}

export function reportedTableHint(mask,language,card,level){
  const items=tableItems.filter((_,i)=>mask&(1<<i)).map(item=>
    item.card==="ankh"?{ru:"крест",de:"Kreuz",en:"cross"}[language]:item[language]).join(", ");
  const lead={ru:"Вы назвали",de:"Ihr habt diese Gegenstände genannt",en:"You mentioned"}[language];
  return lead+": "+items+". "+(card.levels[language]?.[level]??card.levels[language]?.[0]??"");
}

// Bind an approval to both the raw reading and the assignment of items to slots.
export function tableReadingKey(bits){
  return bits ? tableItems.map(item=>item.card).join(",")+":"+bits : null;
}

export function tableReading(response){
  const sample=response?.result;
  if(!response?.success||sample?.stale!==false||sample.ok===false)return null;
  const bits=tableItems.map((_,i)=>sample.values?.["table"+i]);
  return bits.every(v=>v===0||v===1)?bits.join(""):null;
}

export function tableAdvice(bits,card,book,lang){
  const de=lang==="de";
  if(!bits)return {reason:"Нет свежих показаний всех пяти мест стола.",
    answer:lang==="en"?"Which objects are already on the table?": de ?"Welche Gegenstände liegen schon auf dem Tisch?":"Какие предметы уже лежат на столе?"};
  const missing=tableItems.filter((_,i)=>bits[i]==="1");
  const count=5-missing.length;
  const reason="На своих местах: "+count+" из 5. "+(missing.length?"Ещё не на месте: "+missing.map(i=>i.ru).join(", ")+".":"");
  const target=tableItems.find(i=>i.card===card?.id);
  if(target&&!missing.includes(target))return {reason,answer:lang==="en"?"The space for that object is already occupied.": de ?"Der Platz für diesen Gegenstand ist bereits belegt.":"Место для этого предмета уже занято."};
  if(target)return {reason,card};
  if(!missing.length)return {reason,answer:lang==="en"?"All five spaces on the table are occupied.": de ?"Alle fünf Plätze auf dem Tisch sind belegt.":"Все пять мест на столе заняты."};
  if(missing.length===1){
    const next=book.find(c=>c.id===missing[0].card);
    if(next)return {reason,card:next};
  }
  return {reason,answer:lang==="en"?"Look closely at the empty spaces. Which outlines do you recognise?": de ?"Schaut euch die freien Plätze an. Welche Formen erkennt ihr wieder?":"Присмотритесь к свободным местам. Какие очертания вам уже знакомы?"};
}
