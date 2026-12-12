import {requestLuna} from "./krampus-luna.js";
import {coach} from "./krampus-coach.js";

// Hearing, understanding and being stuck are different requests. Match the
// request, not just a word like "again" in a report about a puzzle.
export function followupIntent(text){
  const q=text.toLowerCase().replace(/ё/g,"е").replace(/['’]/g,"").replace(/[^\p{L}\p{N}]+/gu," ").trim();
  if(/не повторя|не надо повтор|don(?:t| t) repeat|do not repeat|nicht wiederhol|ned wiederhol/u.test(q))return null;
  // An explicit prop can change branches, even in a sentence ending "still stuck".
  if(/книг|маск|медвед|решетк|кубик|зель|кот[её]л|анкх|звезд|шнур|водопад|циферблат|\b(?:mask\w*|kessel|buch|book|bear|bär|gitter|gate|würfel|cubes?|stars?|sterne|ankh|seil|rope|cauldron|potion|waterfall|wasserfall|scales|waage)\b/u.test(q))return null;
  if(/объясни(?:те)? (?:это |еще раз )?(?:по)?проще|простыми словами|перефразиру|скажи(?:те)? (?:по)?проще|другими словами|по другому|einfacher|einfacha|leichter erklären|leichter erklärn|anders (?:sagen|erklären|erklarn|erklärn|formulieren)|mit anderen worten|simpler|more simply|simple words|rephrase|in other words|explain (?:it |that )?differently/u.test(q))return "simplify";
  if(/(?:не (?:понял[аи]?|понимаю|понимаем)|(?:nicht|ned|net|nix) (?:ganz |richtig )?(?:verstanden|verstondn|vastondn|verstandn)|versteh(?:e|en)? (?:dich |euch |das |es |des )?(?:nicht|ned|net)|(?:didnt|did not|dont|do not) (?:quite )?(?:understand|get it)|what (?:do|did) you mean|was meinst du damit)(?: |$)/u.test(q)&&!/все равно|все еще|так и не|still |immer noch/u.test(q))return "simplify";
  if(/не расслыш|не слышно|плохо слыш|пропал звук|не (?:у)?слышал[аи]?(?: (?:тебя|вас|подсказку)|$)|(?:nicht|nichts|ned|net|nix) (?:gut |ganz |richtig )?(?:gehört|gehoert|ghört|ghert|gheat)|(?:didnt|couldnt|did not|could not|cant|didn t|couldn t) (?:quite )?(?:hear|catch)(?: it| that| you| the hint)?(?:$| please| repeat)|missed (?:that|the hint|what you said)/u.test(q)
    && !/маск|mask|заклинан|spruch|spell|медвед|bär|bear/u.test(q))return "repeat";
  if(/конкретнее|подробнее|еще (?:одну )?подсказ|все (?:равно|еще) не (?:понима|понял|зна|получ)|так и не понял|все еще застрял|immer noch (?:nicht|ned|net|nix)|(?:no |immer no )(?:immer |oiwei )?(?:ned|net|nix)|(?:nicht|ned|net|nimma|nimmer) weiter|genauer|konkreter|(?:noch |no )(?:einen |ein |an |a )?(?:tipp|hinweis)|still (?:dont|do not|cant|cannot|stuck|confused|have no idea)|more (?:specific|detail|help)|another (?:hint|clue)|stronger hint/u.test(q))return "stronger";
  if(/(?:^| )(?:повтори(?:те)?|повторишь|повторить|wiederhol(?:en|e|st)?|repeat|replay)(?: |$)/u.test(q)
    && !/повторить (?:действие|порядок|код|заклинание)|repeat (?:the )?(?:order|code|spell|sequence|action)|(?:spruch|code|reihenfolge) wiederhol/u.test(q)
    || /^(?:(?:can you|could you|would you|bitte|please|пожалуйста|sag(?:ts)?(?: das)?|sogs?|sag ma|say (?:that|it)) )*(?:noch ?mal|noch einmal|no ?amoi|no ?amol|no moi|noch amoi|again|еще раз)(?: bitte| please| пожалуйста)?$/u.test(q)
    || /(?:kannst|könnt|kannst du|konnst).*(?:noch ?mal|no ?amoi|no ?amol|noch einmal).*(?:sagen|sogn)/u.test(q))return "repeat";
  if(/^(?:(?:я|мы|ich|wir|i|we) )?(?:не понял[аи]?|не понимаю|не понимаем|versteh(?:e|en)? (?:das |es |des )?(?:nicht|ned|net)|check (?:das |des )?(?:nicht|ned|net)|dont (?:get it|understand)|didnt understand)(?: тебя| вас| you| that| it)?$/u.test(q))return "simplify";
  return null;
}

// A short dialect request can be transcribed as English. Only recover these
// near-homophones after a German hint. Preserve the transcript for correction.
export function dialectFollowup({text,unclear},previousLanguage){
  if(previousLanguage!=="de")return null;
  const q=text.toLowerCase().replace(/[^\p{L}]+/gu," ").trim();
  if(unclear&&/^(?:i|you) check (?:des|this|das) (?:net|ned)$/u.test(q))return "simplify";
  if(unclear&&/^sor?gs? ?no (?:amor|amoi|amol)(?: bitte)?$/u.test(q))return "repeat";
  if(/^gib (?:uns|mir) (?:bitte )?noch (?:antith|antipp|an tip)$/u.test(q))return "stronger";
  return null;
}

// Only delivered hints can anchor a follow-up. Both requests need room facts.
export async function adaptHint(book,question,last,intent,call=requestLuna){
  if(!last?.text||!["stronger","simplify"].includes(intent)||!book.cards.some(c=>c.id===last.puzzle))return null;
  const previous=last.coach?.specificity??(1+2*(last.level??0));
  const plan=await coach(book,question,Math.min(5,previous+1),call,intent,last);
  return plan?{...plan,intent}:null;
}
