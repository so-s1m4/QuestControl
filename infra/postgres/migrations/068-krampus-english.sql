CREATE FUNCTION pg_temp.krampus_english(node jsonb, phrases jsonb, keywords jsonb, clues jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE k text; v jsonb; extra jsonb;
BEGIN
 IF jsonb_typeof(node)='array' THEN
   RETURN coalesce((SELECT jsonb_agg(pg_temp.krampus_english(item,phrases,keywords,clues) ORDER BY pos)
     FROM jsonb_array_elements(node) WITH ORDINALITY AS a(item,pos)), '[]');
 ELSIF jsonb_typeof(node)='object' THEN
   FOR k,v IN SELECT * FROM jsonb_each(node) LOOP
     node=jsonb_set(node,ARRAY[k],pg_temp.krampus_english(v,phrases,keywords,clues));
   END LOOP;
   IF node ? 'de' AND NOT node ? 'en' THEN
     extra=phrases->((node->'de')::text);
     IF extra IS NOT NULL THEN node=node||jsonb_build_object('en',extra); END IF;
   END IF;
   IF node ? 'keywords' AND keywords ? (node->>'id') THEN
     node=jsonb_set(node,'{keywords}',(node->'keywords')||(keywords->(node->>'id')));
   END IF;
   IF node ? 'clues' AND clues ? (node->'clues'->>0) THEN
     node=jsonb_set(node,'{clues}',(node->'clues')||(clues->(node->'clues'->>0)));
   END IF;
 END IF;
 RETURN node;
END $$;
UPDATE krampus_radio_book b SET revision=revision+1,cards=pg_temp.krampus_english(cards,
$j${
 "[\"Eine der Masken kennt das Zauberwort, das ihr benötigt.\", \"Achtet auf die Maske mit den brennenden Augen. Auf ihr befindet sich ein euch bereits bekanntes Symbol.\", \"Vergleicht das Zeichen auf der Maske mit euren Fundstücken. Haltet das passende Stück an die Maske.\"]": [
  "One of the masks knows the spell you need.",
  "Look at the mask with glowing eyes. Do you recognise its symbol?",
  "Compare the symbol on the mask with what you have found. Hold the matching piece up to it."
 ],
 "[\"Lauscht der Maske. Welche Worte habt ihr verstanden?\", \"Vergleicht die gehörten Worte mit den Aufzeichnungen im Raum.\", \"Wenn ihr den Spruch in den Aufzeichnungen erkennt, vergleicht damit die Reihenfolge der Runen.\"]": [
  "Listen to the mask. Which words could you make out?",
  "Compare the words you heard with the writings in the room.",
  "If you recognise the spell in the writings, compare it with the order of the runes."
 ],
 "\"Vergleicht die gehörten Worte mit den Aufzeichnungen im Raum.\"": "Compare the words you heard with the writings in the room.",
 "[\"Schaut euch das Gitter an. Hat es besondere Teile?\", \"Schaut euch den rechten unteren Teil des Gitters an.\", \"Die Teile des Gitters lassen sich bewegen. Findet die richtige Reihenfolge.\"]": [
  "Look closely at the bars. Do any parts look unusual?",
  "Look at the lower right part of the gate.",
  "Parts of the gate can move. Find the right sequence."
 ],
 "\"Was verändert sich, wenn ihr die Gitterteile in anderer Reihenfolge bewegt?\"": "What changes when you move the bars in a different order?",
 "[\"Jeder Gegenstand hat seinen Platz.\", \"Sammelt die fünf Gegenstände auf dem Tisch.\", \"Prüft, ob alle fünf Gegenstände auf ihren Plätzen liegen.\"]": [
  "Each object has a place of its own.",
  "Bring the five objects together on the table.",
  "Check whether all five objects are in their places."
 ],
 "[\"Schaut, was sich im Tisch geöffnet hat.\", \"Seht im geöffneten Fach nach.\", \"Schaut euch den Fund an. Wo könntet ihr ihn verwenden?\"]": [
  "Look at what has opened in the table.",
  "Look inside the open compartment.",
  "Look at what you found. Where could you use it?"
 ],
 "\"Vergleicht die belegten und die freien Plätze. Welche Umrisse passen zusammen?\"": "Compare the occupied spaces with the empty ones. Which outlines match?",
 "[\"Schaut euch den Bären an. Was fällt euch an seinem Maul auf?\", \"Schaut euch das Maul des Bären an.\", \"Zieht am Seil im Maul des Bären.\"]": [
  "Look closely at the bear. What do you notice about its mouth?",
  "Take a closer look inside the bear's mouth.",
  "Pull the rope in the bear's mouth."
 ],
 "[\"Schaut euch den Sockel beim Bären an. Was hat sich dort verändert?\", \"Seht euch den Sockel beim Bären von allen Seiten an.\", \"Falls etwas herausgefallen ist, schaut auf seine Form. Wo habt ihr diesen Umriss gesehen?\"]": [
  "Look at the stand by the bear. What has changed there?",
  "Look at the stand by the bear from every side.",
  "If something fell out, look at its shape. Where have you seen that outline?"
 ],
 "[\"Was seht ihr im Maul des Bären?\", \"Achtet auf das Seil.\", \"Zieht am Seil.\"]": [
  "What can you see inside the bear's mouth?",
  "Look closely at the rope.",
  "Pull the rope."
 ],
 "\"Schaut euch den Sockel beim Bären an. Was hat sich dort verändert?\"": "Look at the stand by the bear. What has changed there?",
 "[\"Welcher Trank braut im Kessel?\", \"Nehmt den Stößel aus dem Mörser und lest den Namen des Tranks.\", \"Vergleicht den Namen des Tranks mit den Aufzeichnungen im Raum. Was sagt das Rezept über das Gewicht?\"]": [
  "What potion is brewing in the cauldron?",
  "Take the pestle out of the mortar and read the name of the potion.",
  "Compare the potion's name with the writings in the room. What does the recipe say about weight?"
 ],
 "[\"Welchen Namen könnt ihr im Kessel erkennen?\", \"Wo im Raum habt ihr Aufzeichnungen gesehen, die wie ein Rezept aussehen?\", \"Wiegt die Zutaten aus dem Rezept.\"]": [
  "What name can you make out in the cauldron?",
  "Where in the room have you seen writing that looks like a recipe?",
  "Weigh the ingredients in the recipe."
 ],
 "\"Schaut, was ihr jetzt im Kessel lesen könnt.\"": "Look at what you can now read in the cauldron.",
 "[\"Achtet auf den Sternenhimmel.\", \"Die Sternkarte hilft euch, die Sternbilder zu lesen.\", \"Sucht die fünf größten Sterne und ordnet ihnen die Buchstaben auf der Karte zu.\"]": [
  "Look up at the stars.",
  "The star chart can help you read the constellations.",
  "Find the five largest stars and match them with the letters on the chart."
 ],
 "[\"Schaut euch das Tischbein an.\", \"Prüft die Schublade im Tischbein.\", \"Schaut in die Schublade im Tischbein. Was liegt darin?\"]": [
  "Look closely at the table leg.",
  "Check the drawer in the table leg.",
  "Look inside the drawer in the table leg. What is in it?"
 ],
 "\"Schaut, wo sich die Buchstaben zu einem Wort zusammensetzen lassen.\"": "Look for where the letters can be put together to form a word.",
 "[\"Schaut euch den Umriss des freien Platzes auf dem Tisch an.\", \"Vergleicht den Umriss mit den Dingen, die ihr bereits gesehen habt.\", \"Legt den Fund mit der passenden Form an diese Stelle.\"]": [
  "Look at the outline of the empty space on the table.",
  "Compare its outline with the things you have already seen.",
  "Place the object with the matching shape there."
 ],
 "\"Was auf der offenen Seite erinnert euch an etwas im Raum?\"": "What on the open page reminds you of something in the room?",
 "[\"Schaut euch die Zeichen auf den Scheiben an.\", \"Sucht das Bild im Gitter.\", \"Ordnet den Elementen die römischen Zahlen auf dem Bild zu.\"]": [
  "Look at the symbols on the discs.",
  "Look for the picture in the cage.",
  "Match the elements to the Roman numerals in the picture."
 ],
 "[\"Schaut jetzt zum Sternenhimmel.\", \"Sucht die Sternkarte im Gitter.\", \"Ordnet die fünf größten Sterne den Buchstaben auf der Karte zu.\"]": [
  "Now look up at the stars.",
  "Look for the star chart in the cage.",
  "Match the five largest stars to the letters on the chart."
 ],
 "[\"Prüft das Zeichen auf der Scheibe, an der ihr arbeitet.\", \"Vergleicht ihr Element mit dem Bild im Gitter.\", \"Stellt die römische Zahl für dieses Element ein.\"]": [
  "Check the symbol on the disc you are turning.",
  "Compare its element with the picture in the cage.",
  "Set the Roman numeral for that element."
 ],
 "[\"Prüft die Symbole der Scheiben am Bild im Gitter.\", \"Auf dem Bild gehört zu jedem Element eine römische Zahl.\", \"Stellt diese Zahl an der Scheibe des passenden Elements ein.\"]": [
  "Check the symbols on the discs against the picture in the cage.",
  "Each element in the picture has a Roman numeral.",
  "Set that number on the disc for the matching element."
 ],
 "\"Welche Zeichen an der Wand passen zum Bild im Gitter?\"": "Which symbols on the wall match the picture in the cage?",
 "[\"Wie liegen die Teile des Schiebepuzzles gerade?\", \"Beschreibt der Spielleitung die Anordnung.\", \"Zeigt der Spielleitung, bei welchem Zug ihr feststeckt.\"]": [
  "How are the sliding pieces arranged right now?",
  "Describe the arrangement to the game operator.",
  "Show the game operator which move has you stuck."
 ],
 "[\"Achtet auf die Truhe.\", \"Prüft, ob die Truhe aufgegangen ist.\", \"Falls die Truhe noch verschlossen ist, sagt der Spielleitung Bescheid.\"]": [
  "Take a closer look at the chest.",
  "Check whether the chest has opened.",
  "If the chest is still locked, tell the game operator."
 ],
 "\"Schaut euch um. Was hat sich verändert, als die Teile an ihrem Platz waren?\"": "Look around. What changed when the pieces fell into place?",
 "[\"Prüft die fünf Plätze auf dem Ritualtisch.\", \"Jeder Gegenstand hat seinen Platz.\", \"Prüft, ob alle fünf Gegenstände auf ihren Plätzen stehen.\"]": [
  "Check the five spaces on the ritual table.",
  "Each object has a place of its own.",
  "Check whether all five objects are in their places."
 ],
 "[\"Prüft die fünf Plätze auf dem Ritualtisch.\", \"Jeder Gegenstand hat seinen Platz.\", \"Wenn alle Plätze belegt sind, wartet auf den Beginn der Schlussszene.\"]": [
  "Check the five spaces on the ritual table.",
  "Each object has a place of its own.",
  "When all the spaces are filled, wait for the final scene to begin."
 ],
 "\"Schaut, was jetzt im Inneren zugänglich ist.\"": "Look at what you can now reach inside.",
 "[\"Wo habt ihr den Bärenkopf gesehen?\", \"Schaut auf die Lücke im Maul. Welche Form hat sie?\", \"Vergleicht euren Fund mit der Lücke im Maul.\"]": [
  "Where have you seen the bear's head?",
  "Look at the gap in its mouth. What shape is it?",
  "Compare the object you found with the gap in its mouth."
 ],
 "\"Schaut euch das Tischbein an. Was hat sich darin verändert?\"": "Look closely at the table leg. What has changed inside it?",
 "\"Wo im Raum habt ihr eine ähnliche Form gesehen?\"": "Where in the room have you seen a similar shape?"
}$j$::jsonb,
$j${
 "crystal": [
  "spell",
  "rune"
 ],
 "grid": [
  "cage",
  "bars",
  "gate",
  "grate"
 ],
 "ritual-table": [
  "table",
  "artifact",
  "object",
  "slots"
 ],
 "ankh": [
  "bear",
  "rope",
  "cord",
  "cross"
 ],
 "cup": [
  "cup",
  "goblet",
  "cauldron",
  "pestle",
  "mortar",
  "potion"
 ],
 "knife": [
  "knife",
  "stars",
  "constellation"
 ],
 "book": [
  "book",
  "page"
 ],
 "elements": [
  "disc",
  "disk",
  "wheel",
  "element"
 ],
 "tiles": [
  "tiles",
  "sliding",
  "squares"
 ],
 "lid": [
  "lid",
  "tabletop"
 ],
 "tooth": [
  "tooth",
  "fang",
  "teeth"
 ]
}$j$::jsonb,
$j${
 "светят глаз": [
  "glowing eyes",
  "eyes glow"
 ],
 "услышал слов": [
  "heard words",
  "heard spell"
 ],
 "желез прут": [
  "metal bars"
 ],
 "сдвин прут": [
  "moved bars"
 ],
 "желез пруть": [
  "iron bars"
 ],
 "пуст мест": [
  "empty spaces"
 ],
 "положил стол": [
  "placed table",
  "put table"
 ],
 "шнур паст": [
  "string mouth"
 ],
 "потянул верев": [
  "pulled rope",
  "pulled cord",
  "pulled string"
 ],
 "жидкост бурл": [
  "bubbling liquid"
 ],
 "вынул пест": [
  "removed pestle",
  "took pestle"
 ],
 "звезд": [
  "lights ceiling"
 ],
 "сопостав букв звезд": [
  "matched stars letters"
 ],
 "лист страниц": [
  "open page"
 ],
 "листали страниц": [
  "turned pages"
 ],
 "круг стен": [
  "circles wall"
 ],
 "повернул круг": [
  "turned wheels",
  "turned discs"
 ],
 "двига квадрат": [
  "sliding pieces"
 ],
 "собрал квадрат": [
  "assembled squares",
  "finished sliding"
 ],
 "поднима столеш": [
  "top lifting"
 ],
 "стол открыл": [
  "table opened"
 ],
 "дырк челюст": [
  "gap jaw"
 ],
 "вставил зуб": [
  "inserted tooth",
  "put tooth back"
 ],
 "нашли клык": [
  "found fang",
  "found tooth"
 ]
}$j$::jsonb) FROM games g JOIN rooms r ON r.id=g.room_id WHERE b.game_id=g.id AND lower(r.name)='krampus house';
