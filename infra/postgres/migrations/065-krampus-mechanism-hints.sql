WITH config AS (SELECT $data${
    "crystal": [
      {"when": [["mask", 1]], "reason": "Геркон маски активен. Слышимость фразы датчик не проверяет.", "levels": {"ru": ["Прислушайтесь к маске. Какие слова вы разобрали?", "Поищите услышанное заклинание в Книге Теней.", "Если вы услышали заклинание, найдите его в книге и разложите руны."], "de": ["Lauscht der Maske. Welche Worte habt ihr verstanden?", "Sucht den gehörten Spruch im Buch der Schatten.", "Wenn ihr den Spruch gehört habt, sucht ihn im Buch und ordnet die Runen."]}}
    ],
    "cup": [
      {"when": [["mortar", 1]], "reason": "Вход ступы активен. Прошивка включает режим разгадки печки.", "levels": {"ru": ["Посмотрите, какое название видно в котелке.", "Найдите рецепт зелья в Книге Теней.", "Взвесьте указанные в рецепте ингредиенты."], "de": ["Welchen Namen könnt ihr im Kessel erkennen?", "Sucht das Rezept im Buch der Schatten.", "Wiegt die Zutaten aus dem Rezept."]}}
    ],
    "tooth": [
      {"when": [["bearItem", 1]], "reason": "Геркон у медведя активен. Прошивка подаёт команду отпустить замок ножки стола.", "levels": {"ru": ["Присмотритесь к ножке стола.", "Проверьте ящик в ножке стола.", "Посмотрите, появился ли в ящике ритуальный нож."], "de": ["Schaut euch das Tischbein an.", "Prüft die Schublade im Tischbein.", "Schaut nach, ob ihr dort das Ritualmesser findet."]}}
    ],
    "knife": [
      {"when": [["bearItem", 1]], "reason": "Геркон у медведя активен. Прошивка подаёт команду отпустить замок ножки стола.", "levels": {"ru": ["Присмотритесь к ножке стола.", "Проверьте ящик в ножке стола.", "Посмотрите, появился ли в ящике ритуальный нож."], "de": ["Schaut euch das Tischbein an.", "Prüft die Schublade im Tischbein.", "Schaut nach, ob ihr dort das Ritualmesser findet."]}}
    ],
    "ankh": [
      {"when": [["rope", 1]], "reason": "Сейчас активен вход верёвки. Выдача предмета отдельно не подтверждается.", "levels": {"ru": ["Посмотрите, появился ли анкх у подставки.", "Проверьте подставку с анкхом у медведя.", "Если крест уже у вас, отнесите его к ритуальному столу."], "de": ["Schaut, ob das Ankh am Sockel erschienen ist.", "Prüft den Sockel beim Bären.", "Wenn ihr das Ankh habt, bringt es zum Ritualtisch."]}},
      {"when": [["bearHead", "raised"], ["ir", 1]], "reason": "Голова поднята, ИК-вход активен.", "levels": {"ru": ["Что вы видите в пасти медведя?", "Обратите внимание на верёвку.", "Потяните за верёвку."], "de": ["Was seht ihr im Maul des Bären?", "Achtet auf das Seil.", "Zieht am Seil."]}},
      {"when": [["bearHead", "raised"]], "reason": "Аналоговый вход головы медведя выше 200.", "levels": {"ru": ["Что вы видите в пасти медведя?", "Обратите внимание на верёвку.", "Потяните за верёвку."], "de": ["Was seht ihr im Maul des Bären?", "Achtet auf das Seil.", "Zieht am Seil."]}}
    ],
    "elements": [
      {"when": [["plate1Home", 1], ["plate2Home", 1], ["plate3Home", 1], ["plate4Home", 1]], "reason": "Все четыре датчика положения активны. Это условие включения УФ в прошивке.", "levels": {"ru": ["Теперь взгляните на звёздное небо.", "Ищите карту звёздного неба в клетке.", "Сопоставьте пять самых крупных звёзд с буквами на карте."], "de": ["Schaut jetzt zum Sternenhimmel.", "Sucht die Sternkarte im Gitter.", "Ordnet die fünf größten Sterne den Buchstaben auf der Karte zu."]}},
      {"when": [["plate1Home", 0], ["plate1Move", 1]], "reason": "У диска 1 активен вход движения, контакт верной позиции разомкнут.", "levels": {"ru": ["Проверьте символ на диске, с которым работаете.", "Сверьте его стихию с картиной в клетке.", "Выставьте римскую цифру этой стихии на диске."], "de": ["Prüft das Zeichen auf der Scheibe, an der ihr arbeitet.", "Vergleicht ihr Element mit dem Bild im Gitter.", "Stellt die römische Zahl für dieses Element ein."]}},
      {"when": [["plate2Home", 0], ["plate2Move", 1]], "reason": "У диска 2 активен вход движения, контакт верной позиции разомкнут.", "levels": {"ru": ["Проверьте символ на диске, с которым работаете.", "Сверьте его стихию с картиной в клетке.", "Выставьте римскую цифру этой стихии на диске."], "de": ["Prüft das Zeichen auf der Scheibe, an der ihr arbeitet.", "Vergleicht ihr Element mit dem Bild im Gitter.", "Stellt die römische Zahl für dieses Element ein."]}},
      {"when": [["plate3Home", 0], ["plate3Move", 1]], "reason": "У диска 3 активен вход движения, контакт верной позиции разомкнут.", "levels": {"ru": ["Проверьте символ на диске, с которым работаете.", "Сверьте его стихию с картиной в клетке.", "Выставьте римскую цифру этой стихии на диске."], "de": ["Prüft das Zeichen auf der Scheibe, an der ihr arbeitet.", "Vergleicht ihr Element mit dem Bild im Gitter.", "Stellt die römische Zahl für dieses Element ein."]}},
      {"when": [["plate4Home", 0], ["plate4Move", 1]], "reason": "У диска 4 активен вход движения, контакт верной позиции разомкнут.", "levels": {"ru": ["Проверьте символ на диске, с которым работаете.", "Сверьте его стихию с картиной в клетке.", "Выставьте римскую цифру этой стихии на диске."], "de": ["Prüft das Zeichen auf der Scheibe, an der ihr arbeitet.", "Vergleicht ihr Element mit dem Bild im Gitter.", "Stellt die römische Zahl für dieses Element ein."]}},
      {"when": [["plate1Home", 0]], "reason": "Диск 1 вне целевой позиции.", "levels": {"ru": ["Не все диски на своих местах. Сверьте символы с картиной в клетке.", "На картине каждой стихии соответствует римская цифра.", "Выставьте цифру на диске с соответствующей стихией."], "de": ["Prüft die Symbole der Scheiben am Bild im Gitter.", "Auf dem Bild gehört zu jedem Element eine römische Zahl.", "Stellt diese Zahl an der Scheibe des passenden Elements ein."]}},
      {"when": [["plate2Home", 0]], "reason": "Диск 2 вне целевой позиции.", "levels": {"ru": ["Не все диски на своих местах. Сверьте символы с картиной в клетке.", "На картине каждой стихии соответствует римская цифра.", "Выставьте цифру на диске с соответствующей стихией."], "de": ["Prüft die Symbole der Scheiben am Bild im Gitter.", "Auf dem Bild gehört zu jedem Element eine römische Zahl.", "Stellt diese Zahl an der Scheibe des passenden Elements ein."]}},
      {"when": [["plate3Home", 0]], "reason": "Диск 3 вне целевой позиции.", "levels": {"ru": ["Не все диски на своих местах. Сверьте символы с картиной в клетке.", "На картине каждой стихии соответствует римская цифра.", "Выставьте цифру на диске с соответствующей стихией."], "de": ["Prüft die Symbole der Scheiben am Bild im Gitter.", "Auf dem Bild gehört zu jedem Element eine römische Zahl.", "Stellt diese Zahl an der Scheibe des passenden Elements ein."]}},
      {"when": [["plate4Home", 0]], "reason": "Диск 4 вне целевой позиции.", "levels": {"ru": ["Не все диски на своих местах. Сверьте символы с картиной в клетке.", "На картине каждой стихии соответствует римская цифра.", "Выставьте цифру на диске с соответствующей стихией."], "de": ["Prüft die Symbole der Scheiben am Bild im Gitter.", "Auf dem Bild gehört zu jedem Element eine römische Zahl.", "Stellt diese Zahl an der Scheibe des passenden Elements ein."]}}
    ],
    "tiles": [
      {"when": [["puzzle15", "triggered"]], "reason": "Аналоговый вход пятнашек в зоне срабатывания (≤428). Прошивка отпускает магнит сундука.", "levels": {"ru": ["Обратите внимание на сундук.", "Проверьте, открылся ли сундук.", "Если сундук по-прежнему закрыт, сообщите оператору."], "de": ["Achtet auf die Truhe.", "Prüft, ob die Truhe aufgegangen ist.", "Falls die Truhe noch verschlossen ist, sagt der Spielleitung Bescheid."]}}
    ],
    "lid": [
      {"when": [["tableTop", 1], ["tableBottom", 0]], "reason": "Активен верхний концевик крышки.", "levels": {"ru": ["Посмотрите, что открылось в столе.", "Осмотрите открывшееся отделение.", "Найденный ключ откроет вам путь домой."], "de": ["Schaut, was sich im Tisch geöffnet hat.", "Seht im geöffneten Fach nach.", "Der gefundene Schlüssel öffnet euch den Heimweg."]}},
      {"when": [["tableTop", 0], ["tableBottom", 1]], "reason": "Активен нижний концевик крышки.", "levels": {"ru": ["Проверьте пять мест на ритуальном столе.", "У каждого предмета своё место.", "Если все места заняты, подождите начала финальной сцены."], "de": ["Prüft die fünf Plätze auf dem Ritualtisch.", "Jeder Gegenstand hat seinen Platz.", "Wenn alle Plätze belegt sind, wartet auf den Beginn der Schlussszene."]}}
    ],
    "ritual-table": [
      {"when": [["tableTop", 1], ["tableBottom", 0]], "reason": "Активен верхний концевик крышки.", "levels": {"ru": ["Посмотрите, что открылось в столе.", "Осмотрите открывшееся отделение.", "Найденный ключ откроет вам путь домой."], "de": ["Schaut, was sich im Tisch geöffnet hat.", "Seht im geöffneten Fach nach.", "Der gefundene Schlüssel öffnet euch den Heimweg."]}}
    ]
  }$data$::jsonb AS rules, $data${
    "cup": [
      "ступ",
      "пестик",
      "зель",
      "котел",
      "котёл",
      "mörser",
      "stößel",
      "kessel",
      "trank"
    ],
    "ankh": [
      "медвед",
      "мишк",
      "верёвк",
      "веревк",
      "bär",
      "seil",
      "пасть",
      "maul"
    ],
    "knife": [
      "ножк"
    ]
  }$data$::jsonb AS words, $data$[
    {"id": "elements", "name": "Диски стихий · Elementescheiben", "keywords": ["диск", "стихи", "тарелк", "scheib", "element", "teller"], "levels": {"ru": ["Присмотритесь к символам на дисках.", "Картину с подсказкой ищите в клетке.", "Сопоставьте стихии с римскими цифрами на картине."], "de": ["Schaut euch die Zeichen auf den Scheiben an.", "Sucht das Bild im Gitter.", "Ordnet den Elementen die römischen Zahlen auf dem Bild zu."]}, "facts": "Присмотритесь к символам на дисках. Картину с подсказкой ищите в клетке. Сопоставьте стихии с римскими цифрами на картине.", "signs": "Диски стихий · Elementescheiben", "difficulty": "Команда спрашивает о механизме."},
    {"id": "tiles", "name": "Пятнашки · Schiebepuzzle", "keywords": ["пятнаш", "schiebepuzzle", "schiebespiel"], "levels": {"ru": ["Как сейчас расположены детали пятнашек?", "Опишите расположение деталей оператору.", "Покажите оператору, на каком ходе вы остановились."], "de": ["Wie liegen die Teile des Schiebepuzzles gerade?", "Beschreibt der Spielleitung die Anordnung.", "Zeigt der Spielleitung, bei welchem Zug ihr feststeckt."]}, "facts": "Как сейчас расположены детали пятнашек? Опишите расположение деталей оператору. Покажите оператору, на каком ходе вы остановились.", "signs": "Пятнашки · Schiebepuzzle", "difficulty": "Команда спрашивает о механизме."},
    {"id": "lid", "name": "Крышка стола · Tischdeckel", "keywords": ["крышк", "tischdeckel", "deckel"], "levels": {"ru": ["Проверьте места пяти ритуальных предметов.", "У каждого предмета своё место на столе.", "Проверьте, все ли пять предметов стоят на своих местах."], "de": ["Prüft die fünf Plätze auf dem Ritualtisch.", "Jeder Gegenstand hat seinen Platz.", "Prüft, ob alle fünf Gegenstände auf ihren Plätzen stehen."]}, "facts": "Проверьте места пяти ритуальных предметов. У каждого предмета своё место на столе. Проверьте, все ли пять предметов стоят на своих местах.", "signs": "Крышка стола · Tischdeckel", "difficulty": "Команда спрашивает о механизме."},
    {"id": "tooth", "name": "Зуб медведя · Bärenzahn", "keywords": ["зуб", "zahn", "bärenzahn"], "levels": {"ru": ["Где вы видели голову медведя?", "Присмотритесь, какого зуба не хватает.", "Верните найденный зуб на его место в голове медведя."], "de": ["Wo habt ihr den Bärenkopf gesehen?", "Schaut, welcher Zahn fehlt.", "Setzt den gefundenen Zahn an seinen Platz im Bärenkopf."]}, "facts": "Где вы видели голову медведя? Присмотритесь, какого зуба не хватает. Верните найденный зуб на его место в голове медведя.", "signs": "Зуб медведя · Bärenzahn", "difficulty": "Команда спрашивает о механизме."}
  ]$data$::jsonb AS extra)
UPDATE krampus_radio_book b SET cards=(
  SELECT jsonb_agg(
    CASE WHEN rules ? (card->>'id') THEN jsonb_build_object('sensorHints',rules->(card->>'id')) ELSE '{}'::jsonb END
    || card || CASE WHEN words ? (card->>'id') THEN jsonb_build_object('keywords',
      (card->'keywords') || (SELECT coalesce(jsonb_agg(w),'[]'::jsonb) FROM jsonb_array_elements(words->(card->>'id')) w
      WHERE NOT (card->'keywords') @> jsonb_build_array(w))) ELSE '{}'::jsonb END ORDER BY pos)
  FROM jsonb_array_elements(b.cards || (SELECT coalesce(jsonb_agg(e),'[]'::jsonb) FROM jsonb_array_elements(extra) e
    WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(b.cards) old WHERE old->>'id'=e->>'id'))) WITH ORDINALITY AS entries(card,pos)
), revision=b.revision+1 FROM config,games g JOIN rooms r ON r.id=g.room_id
WHERE b.game_id=g.id AND lower(r.name)='krampus house';
