-- Full sentences for semantic matching, editable in the existing player observations.
ALTER TABLE krampus_radio_draft ADD COLUMN dialogue_observation integer;
WITH examples AS (SELECT $j$
{
  "grid":["Vor uns versperren Stangen aus Eisen den Durchgang.","Wir stecken hinter Gittern fest und suchen einen Weg nach draußen."],
  "ankh":["Aus dem Maul des Bären hängt eine Leine herunter.","Da baumelt ein Seil zwischen den Zähnen des Tieres.","Wir haben an der Schnur im Maul gezogen und sie wieder losgelassen.","tau maul","leine maul"],
  "crystal":["Wir sehen ein Gesicht mit leuchtenden Augen.","Wir haben eine Stimme gehört und fragen uns, was die Worte bedeuten."],
  "cup":["In einem Topf blubbert eine Flüssigkeit und wir suchen das Rezept.","В котелке кипит и булькает жидкость.","Im Kessel kocht und dampft ein Gebräu.","Wir haben einen Stößel aus einer Schale genommen.","gebräu topf","в кастрюл булька","topf blubb"],
  "knife":["An der Decke funkeln Lichtpunkte wie Sterne.","Wir versuchen, am Himmel ein Sternbild zu erkennen."],
  "book":["Wir halten ein aufgeschlagenes Buch in den Händen.","Wir blättern durch die beschriebenen Seiten."],
  "ritual-table":["Auf dem Tisch gibt es Vertiefungen für Gegenstände.","Wir haben vier Sachen abgelegt und ein Platz ist noch leer."],
  "elements":["An der Wand hängen runde Scheiben mit Zeichen darauf.","Wir drehen an den Rädern und vergleichen die römischen Zahlen."],
  "tiles":["Wir schieben kleine quadratische Felder hin und her.","Ein Bild besteht aus verschiebbaren Kacheln."],
  "lid":["Die Tischplatte hat sich von selbst gehoben.","Der Deckel am Tisch ist jetzt offen."],
  "tooth":["Im Gebiss des Tieres fehlt ein Zahn.","Wir haben einen Fangzahn gefunden und suchen die passende Lücke."]
}
$j$::jsonb AS phrases)
UPDATE krampus_radio_book b SET cards=(
  SELECT jsonb_agg(CASE WHEN phrases ? (card->>'id')
    THEN jsonb_set(card,'{observations}',coalesce(card->'observations','[]') ||
         jsonb_build_array(jsonb_build_object('clues',phrases->(card->>'id'))))
    ELSE card END ORDER BY pos)
  FROM jsonb_array_elements(b.cards) WITH ORDINALITY AS e(card,pos)
), revision=b.revision+1
FROM examples,games g JOIN rooms r ON r.id=g.room_id
WHERE b.game_id=g.id AND lower(r.name)='krampus house' AND jsonb_array_length(b.cards)>0;
