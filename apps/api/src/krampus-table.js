// The Arduino publishes the five reed switches in this order. LOW means occupied.
export const tableItems=[
  {card:"crystal",ru:"кристалл",de:"Kristall"},
  {card:"book",ru:"книга",de:"Buch"},
  {card:"cup",ru:"кубок",de:"Kelch"},
  {card:"knife",ru:"нож",de:"Messer"},
  {card:"ankh",ru:"анкх",de:"Ankh"}
];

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
