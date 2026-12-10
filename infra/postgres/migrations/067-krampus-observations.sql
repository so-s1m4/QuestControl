CREATE FUNCTION pg_temp.refresh_krampus_hint(card jsonb, words jsonb, examples jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE lang text; i integer; j integer; k text[]; old_text text;
BEGIN
  FOR j IN -1..(coalesce(jsonb_array_length(card->'sensorHints'),0)-1) LOOP
    FOREACH lang IN ARRAY ARRAY['ru','de'] LOOP
      FOR i IN 0..2 LOOP
        k := ARRAY['levels',lang,i::text];
        IF j>=0 THEN k:=ARRAY['sensorHints',j::text]||k; END IF;
        old_text:=card#>>k;
        IF words ? old_text THEN
          card:=jsonb_set(card,k,words->old_text);
          IF j=-1 AND card#>ARRAY['recordings',lang,i::text] IS NOT NULL THEN
            card:=jsonb_set(card,ARRAY['recordings',lang,i::text],'null'::jsonb);
          END IF;
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;
  RETURN card || jsonb_build_object('observations',coalesce(card->'observations','[]')||coalesce(examples->(card->>'id'),'[]'));
END $$;
WITH config AS (SELECT $j${
 "Если анкх уже у вас, положите его на своё место. Если ещё ищете, обратите внимание на медведя.": "Присмотритесь к медведю. Что замечаете у него в пасти?",
 "Habt ihr das Ankh schon, legt es an seinen Platz. Sucht ihr es noch, achtet auf den Bären.": "Schaut euch den Bären an. Was fällt euch an seinem Maul auf?",
 "Посмотрите, появился ли анкх у подставки.": "Присмотритесь к подставке у медведя. Что там изменилось?",
 "Schaut, ob das Ankh am Sockel erschienen ist.": "Schaut euch den Sockel beim Bären an. Was hat sich dort verändert?",
 "Проверьте подставку с анкхом у медведя.": "Осмотрите подставку у медведя со всех сторон.",
 "Prüft den Sockel beim Bären.": "Seht euch den Sockel beim Bären von allen Seiten an.",
 "Если крест уже у вас, отнесите его к ритуальному столу.": "Если что-то выпало, рассмотрите форму находки. Где вы видели похожее очертание?",
 "Wenn ihr das Ankh habt, bringt es zum Ritualtisch.": "Falls etwas herausgefallen ist, schaut auf seine Form. Wo habt ihr diesen Umriss gesehen?",
 "У Книги Теней есть своё место на столе.": "Присмотритесь к очертаниям пустого места на столе.",
 "Das Buch der Schatten hat einen Platz auf dem Tisch.": "Schaut euch den Umriss des freien Platzes auf dem Tisch an.",
 "Проверьте место для книги на ритуальном столе.": "Сравните этот контур с формой вещей, которые вы уже видели.",
 "Prüft den Platz für das Buch auf dem Ritualtisch.": "Vergleicht den Umriss mit den Dingen, die ihr bereits gesehen habt.",
 "Положите Книгу Теней на её место.": "Приложите находку похожей формы к этому месту.",
 "Legt das Buch der Schatten auf seinen Platz.": "Legt den Fund mit der passenden Form an diese Stelle.",
 "Посмотрите, появился ли в ящике ритуальный нож.": "Загляните в ящик в ножке стола. Что внутри?",
 "Schaut nach, ob ihr dort das Ritualmesser findet.": "Schaut in die Schublade im Tischbein. Was liegt darin?",
 "Найденный ключ откроет вам путь домой.": "Осмотрите находку. Где она могла бы пригодиться?",
 "Der gefundene Schlüssel öffnet euch den Heimweg.": "Schaut euch den Fund an. Wo könntet ihr ihn verwenden?",
 "Поднесите Анкх к маске, и она заговорит.": "Сравните знак на маске с тем, что уже нашли. Поднесите находку с таким знаком к маске.",
 "Haltet das Ankh an die Maske, und sie wird zu euch sprechen.": "Vergleicht das Zeichen auf der Maske mit euren Fundstücken. Haltet das passende Stück an die Maske.",
 "Присмотритесь, какого зуба не хватает.": "Присмотритесь к промежутку в пасти. Какая у него форма?",
 "Schaut, welcher Zahn fehlt.": "Schaut auf die Lücke im Maul. Welche Form hat sie?",
 "Верните найденный зуб на его место в голове медведя.": "Сравните то, что нашли, с промежутком в пасти.",
 "Setzt den gefundenen Zahn an seinen Platz im Bärenkopf.": "Vergleicht euren Fund mit der Lücke im Maul.",
 "Найдите рецепт в Книге Теней и взвесьте ингредиенты.": "Сверьте название зелья с записями в комнате. Что в рецепте сказано о весе?",
 "Sucht das Rezept im Buch der Schatten und wiegt die Zutaten.": "Vergleicht den Namen des Tranks mit den Aufzeichnungen im Raum. Was sagt das Rezept über das Gewicht?",
 "Найдите рецепт зелья в Книге Теней.": "Где в комнате вы видели записи, похожие на рецепт?",
 "Sucht das Rezept im Buch der Schatten.": "Wo im Raum habt ihr Aufzeichnungen gesehen, die wie ein Rezept aussehen?",
 "Поищите услышанное заклинание в Книге Теней.": "Сравните услышанные слова с записями в комнате.",
 "Sucht den gehörten Spruch im Buch der Schatten.": "Vergleicht die gehörten Worte mit den Aufzeichnungen im Raum.",
 "Если вы услышали заклинание, найдите его в книге и разложите руны.": "Если узнали заклинание в записях, сверьте с ним порядок рун.",
 "Wenn ihr den Spruch gehört habt, sucht ihn im Buch und ordnet die Runen.": "Wenn ihr den Spruch in den Aufzeichnungen erkennt, vergleicht damit die Reihenfolge der Runen."
}$j$::jsonb AS words, $j${
 "grid": [
  {
   "clues": [
    "желез прут",
    "металл прут",
    "за пруть",
    "stangen metall",
    "hinter stäben",
    "eisenstäb",
    "gitterstäb"
   ]
  },
  {
   "clues": [
    "сдвин прут",
    "двигал прут",
    "stäbe verschoben",
    "stangen bewegt"
   ],
   "next": {
    "ru": "Что меняется, если двигать части решётки в другом порядке?",
    "de": "Was verändert sich, wenn ihr die Gitterteile in anderer Reihenfolge bewegt?"
   }
  },
  {
   "clues": [
    "желез пруть",
    "желез решет",
    "металличес пруть",
    "metallstäbe",
    "eiserne stäbe"
   ]
  }
 ],
 "ankh": [
  {
   "clues": [
    "шнур паст",
    "шнур дерг",
    "шнур потян",
    "веревк дерн",
    "schnur",
    "strick",
    "maul tier"
   ]
  },
  {
   "clues": [
    "потянул верев",
    "дернул шнур",
    "потянул шнур",
    "потянул отпустил",
    "gezogen losgelassen",
    "дернул верев",
    "дергал верев",
    "тянули верев",
    "seil gezogen",
    "schnur gezogen",
    "strick gezogen"
   ],
   "next": {
    "ru": "Присмотритесь к подставке у медведя. Что там изменилось?",
    "de": "Schaut euch den Sockel beim Bären an. Was hat sich dort verändert?"
   }
  }
 ],
 "crystal": [
  {
   "clues": [
    "светят глаз",
    "горят глаз",
    "загорел глаз",
    "глаз свет",
    "leucht augen",
    "augen glüh",
    "augen brenn"
   ]
  },
  {
   "clues": [
    "услышал слов",
    "услышал заклин",
    "услышал голос",
    "wort gehört",
    "spruch gehört",
    "stimme gehört"
   ],
   "next": {
    "ru": "Попробуйте сопоставить услышанные слова с записями в комнате.",
    "de": "Vergleicht die gehörten Worte mit den Aufzeichnungen im Raum."
   }
  }
 ],
 "cup": [
  {
   "clues": [
    "жидкост бурл",
    "бурлит кот",
    "что варит",
    "дымящ кот",
    "жидкост кип",
    "flüssigkeit brodel",
    "etwas brodel",
    "etwas kocht",
    "dampf topf"
   ]
  },
  {
   "clues": [
    "вынул пест",
    "вытащил пест",
    "достал толкуш",
    "stößel heraus",
    "stössel heraus",
    "stößel genommen"
   ],
   "next": {
    "ru": "Посмотрите, что теперь можно прочесть в котелке.",
    "de": "Schaut, was ihr jetzt im Kessel lesen könnt."
   }
  }
 ],
 "knife": [
  {
   "clues": [
    "звезд",
    "созвезди",
    "точк потол",
    "огоньк потол",
    "светящ точк наверх",
    "sterne",
    "sternbild",
    "punkte decke",
    "lichter decke",
    "punkte himmel"
   ]
  },
  {
   "clues": [
    "сопостав букв звезд",
    "нашли букв звезд",
    "buchstaben stern zugeordnet"
   ],
   "next": {
    "ru": "Посмотрите, где буквы можно сложить в слово.",
    "de": "Schaut, wo sich die Buchstaben zu einem Wort zusammensetzen lassen."
   }
  }
 ],
 "book": [
  {
   "clues": [
    "лист страниц",
    "страниц",
    "переплет",
    "blättern",
    "seiten",
    "einband"
   ]
  },
  {
   "clues": [
    "листали страниц",
    "открыли книг",
    "seiten durchgeblättert",
    "buch aufgeschlagen"
   ],
   "next": {
    "ru": "Что на открытой странице похоже на то, что вы видели в комнате?",
    "de": "Was auf der offenen Seite erinnert euch an etwas im Raum?"
   }
  }
 ],
 "elements": [
  {
   "clues": [
    "круг стен",
    "кружк стен",
    "колес стен",
    "кругл символ",
    "вращ круг",
    "крутим круг",
    "римск цифр",
    "runde wand",
    "räder wand",
    "rädern wand",
    "römisch zahl",
    "runde zeichen"
   ]
  },
  {
   "clues": [
    "повернул круг",
    "покрутил круг",
    "scheiben gedreht",
    "räder gedreht"
   ],
   "next": {
    "ru": "Какие символы на стене соответствуют рисунку в клетке?",
    "de": "Welche Zeichen an der Wand passen zum Bild im Gitter?"
   }
  }
 ],
 "tiles": [
  {
   "clues": [
    "двига квадрат",
    "передвиг квадрат",
    "сдвиг плитк",
    "квадрат двига",
    "квадрат движе",
    "plättchen verschieb",
    "quadrate schieb",
    "quadrate verschieb",
    "schieb stein"
   ]
  },
  {
   "clues": [
    "собрал квадрат",
    "собрал пятнаш",
    "plättchen geordnet",
    "schiebepuzzle gelöst"
   ],
   "next": {
    "ru": "Осмотритесь рядом. Что изменилось, когда детали встали на место?",
    "de": "Schaut euch um. Was hat sich verändert, als die Teile an ihrem Platz waren?"
   }
  }
 ],
 "lid": [
  {
   "clues": [
    "поднима столеш",
    "верх стол подня",
    "стол открыл",
    "стол подня",
    "platte hebt",
    "tisch geöffnet",
    "tisch öffnet",
    "tisch hoch"
   ]
  },
  {
   "clues": [
    "стол открыл",
    "стол поднял",
    "столешниц подняла",
    "tisch geöffnet",
    "tisch aufgegangen"
   ],
   "next": {
    "ru": "Посмотрите, что стало доступно внутри.",
    "de": "Schaut, was jetzt im Inneren zugänglich ist."
   }
  }
 ],
 "ritual-table": [
  {
   "clues": [
    "пуст мест",
    "пуст ячей",
    "пуст выем",
    "выемк",
    "пять мест",
    "положил стол",
    "углублен",
    "frei platz",
    "plätze frei",
    "stelle leer",
    "leere stelle",
    "mulden",
    "vertiefung",
    "auf tisch gelegt"
   ]
  },
  {
   "clues": [
    "положил стол",
    "расставил предмет",
    "tisch gelegt",
    "gegenstände aufgestellt"
   ],
   "next": {
    "ru": "Осмотрите занятые и свободные места. Какие очертания совпадают?",
    "de": "Vergleicht die belegten und die freien Plätze. Welche Umrisse passen zusammen?"
   }
  }
 ],
 "tooth": [
  {
   "clues": [
    "дырк челюст",
    "пробел челюст",
    "челюст пуст",
    "клык",
    "lücke gebiss",
    "lücke kiefer",
    "fangzahn"
   ]
  },
  {
   "clues": [
    "вставил зуб",
    "вставил клык",
    "вернул зуб",
    "zahn eingesetzt",
    "zahn gesteckt"
   ],
   "next": {
    "ru": "Осмотрите ножку стола. Что в ней изменилось?",
    "de": "Schaut euch das Tischbein an. Was hat sich darin verändert?"
   }
  },
  {
   "clues": [
    "нашли клык",
    "нашли зуб",
    "zahn gefunden",
    "fangzahn gefunden"
   ],
   "next": {
    "ru": "Осмотритесь: где вы уже видели похожую форму?",
    "de": "Wo im Raum habt ihr eine ähnliche Form gesehen?"
   }
  }
 ]
}$j$::jsonb AS examples)
UPDATE krampus_radio_book b SET cards=(SELECT jsonb_agg(pg_temp.refresh_krampus_hint(card,words,examples) ORDER BY pos)
  FROM jsonb_array_elements(b.cards) WITH ORDINALITY AS e(card,pos)),revision=b.revision+1
FROM config,games g JOIN rooms r ON r.id=g.room_id WHERE b.game_id=g.id AND lower(r.name)='krampus house';
