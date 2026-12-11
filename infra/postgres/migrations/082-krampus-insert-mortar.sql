-- Update the shipped wording while preserving local additions and the card order.
DO $$
DECLARE
  book record;
  card jsonb;
  corrected jsonb;
  source text;
  replacement text[];
  lang text;
BEGIN
  FOR book IN
    SELECT b.game_id, e.n, e.card FROM krampus_radio_book b
    JOIN games g ON g.id=b.game_id JOIN rooms r ON r.id=g.room_id
    CROSS JOIN LATERAL jsonb_array_elements(b.cards) WITH ORDINALITY AS e(card,n)
    WHERE lower(r.name)='krampus house' AND e.card->>'id'='cup'
  LOOP
    card := book.card;
    source := card::text;
    FOREACH replacement SLICE 1 IN ARRAY ARRAY[
      ['Выньте пестик из ступы','Вставьте ступу в ступицу'],
      ['Nehmt den Stößel aus dem Mörser','Setzt den Mörser in die Halterung ein'],
      ['Take the pestle out of the mortar','Fit the mortar into its holder'],
      ['Рядом ступа с пестиком, который игрок может назвать давилкой, палочкой, толкушкой или ручкой в миске.','Рядом ступа и ступица, куда вставляют ступу.'],
      ['Когда из ступы вынимают пестик','Когда ступу вставляют в ступицу'],
      ['Вход ступы подтверждает состояние пестика.','Активный вход ступы включает режим разгадки печки.'],
      ['вынул пест','вставил ступ'],['вытащил пест','вставили ступ'],['достал толкуш','поставил ступ'],
      ['stößel heraus','mörser eingesetzt'],['stössel heraus','mörser eingesteckt'],['stößel genommen','mörser halterung gesetzt'],
      ['removed pestle','inserted mortar'],['took pestle','put mortar holder'],
      ['Wir haben einen Stößel aus einer Schale genommen.','Wir haben den Mörser in seine Halterung eingesetzt.']
    ] LOOP
      source := replace(source,replacement[1],replacement[2]);
    END LOOP;
    corrected := source::jsonb;
    IF corrected IS DISTINCT FROM card THEN
      corrected := jsonb_set(corrected,'{observations}',coalesce(corrected->'observations','[]'::jsonb) || '[{
        "clues":["вынули ступ","достали ступ","mörser herausgenommen","mörser rausgenommen","took mortar out","removed mortar"],
        "next":{"ru":"Вставьте ступу в ступицу и посмотрите, что появится в котле.","de":"Setzt den Mörser in die Halterung ein. Was erscheint im Kessel?","en":"Fit the mortar into its holder. What appears in the cauldron?"}
      }]'::jsonb);
      FOREACH lang IN ARRAY ARRAY['de','ru','en'] LOOP
        IF corrected#>ARRAY['levels',lang,'1'] IS DISTINCT FROM card#>ARRAY['levels',lang,'1']
          AND corrected#>ARRAY['recordings',lang,'1'] IS NOT NULL THEN
          corrected := jsonb_set(corrected,ARRAY['recordings',lang,'1'],'null'::jsonb);
        END IF;
      END LOOP;
      UPDATE krampus_radio_book SET cards=jsonb_set(cards,ARRAY[(book.n-1)::text],corrected),revision=revision+1
        WHERE game_id=book.game_id;
    END IF;
  END LOOP;
END $$;
