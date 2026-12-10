ALTER TABLE krampus_radio_draft ADD COLUMN table_reading text;
UPDATE krampus_radio_book b SET cards=b.cards || (
  SELECT coalesce(jsonb_agg(item),'[]'::jsonb) FROM jsonb_array_elements($cards$[
  {
    "id": "ritual-table",
    "name": "Ритуальный стол · Ritualtisch",
    "keywords": [
      "стол",
      "артефакт",
      "предмет",
      "tisch",
      "artefakt",
      "gegenständ",
      "gegenstand",
      "чего не хватает",
      "was fehlt",
      "was fehlt noch",
      "was fehlt uns"
    ],
    "levels": {
      "ru": [
        "У каждого ритуального предмета своё место.",
        "Соберите пять предметов на столе.",
        "Проверьте, все ли пять предметов на своих местах."
      ],
      "de": [
        "Jeder Gegenstand hat seinen Platz.",
        "Sammelt die fünf Gegenstände auf dem Tisch.",
        "Prüft, ob alle fünf Gegenstände auf ihren Plätzen liegen."
      ]
    },
    "facts": "У каждого ритуального предмета своё место. Соберите пять предметов на столе. Проверьте, все ли пять предметов на своих местах.",
    "signs": "Ритуальный стол · Ritualtisch",
    "difficulty": "Команда ищет предмет или его место."
  },
  {
    "id": "ankh",
    "name": "Анкх · Ankh",
    "keywords": [
      "крест",
      "анкх",
      "ankh",
      "ankch",
      "kreuz"
    ],
    "levels": {
      "ru": [
        "Если анкх уже у вас, положите его на своё место. Если ещё ищете, обратите внимание на медведя.",
        "Присмотритесь к пасти медведя.",
        "Потяните за верёвку в пасти медведя."
      ],
      "de": [
        "Habt ihr das Ankh schon, legt es an seinen Platz. Sucht ihr es noch, achtet auf den Bären.",
        "Schaut euch das Maul des Bären an.",
        "Zieht am Seil im Maul des Bären."
      ]
    },
    "facts": "Если анкх уже у вас, положите его на своё место. Если ещё ищете, обратите внимание на медведя. Присмотритесь к пасти медведя. Потяните за верёвку в пасти медведя.",
    "signs": "Анкх · Ankh",
    "difficulty": "Команда ищет предмет или его место."
  },
  {
    "id": "cup",
    "name": "Кубок · Kelch",
    "keywords": [
      "кубок",
      "кубка",
      "kelch",
      "pokal"
    ],
    "levels": {
      "ru": [
        "Какое зелье варится в котле?",
        "Выньте пестик из ступы и прочтите название зелья.",
        "Найдите рецепт в Книге Теней и взвесьте ингредиенты."
      ],
      "de": [
        "Welcher Trank braut im Kessel?",
        "Nehmt den Stößel aus dem Mörser und lest den Namen des Tranks.",
        "Sucht das Rezept im Buch der Schatten und wiegt die Zutaten."
      ]
    },
    "facts": "Какое зелье варится в котле? Выньте пестик из ступы и прочтите название зелья. Найдите рецепт в Книге Теней и взвесьте ингредиенты.",
    "signs": "Кубок · Kelch",
    "difficulty": "Команда ищет предмет или его место."
  },
  {
    "id": "knife",
    "name": "Нож Атам · Messer",
    "keywords": [
      "атам",
      "нож",
      "messer",
      "atham"
    ],
    "levels": {
      "ru": [
        "Обратите внимание на звёздное небо.",
        "Карта звёздного неба поможет прочесть созвездия.",
        "Найдите пять крупнейших звёзд и сопоставьте их с буквами на карте."
      ],
      "de": [
        "Achtet auf den Sternenhimmel.",
        "Die Sternkarte hilft euch, die Sternbilder zu lesen.",
        "Sucht die fünf größten Sterne und ordnet ihnen die Buchstaben auf der Karte zu."
      ]
    },
    "facts": "Обратите внимание на звёздное небо. Карта звёздного неба поможет прочесть созвездия. Найдите пять крупнейших звёзд и сопоставьте их с буквами на карте.",
    "signs": "Нож Атам · Messer",
    "difficulty": "Команда ищет предмет или его место."
  },
  {
    "id": "book",
    "name": "Книга Теней · Buch der Schatten",
    "keywords": [
      "книг",
      "buch"
    ],
    "levels": {
      "ru": [
        "У Книги Теней есть своё место на столе.",
        "Проверьте место для книги на ритуальном столе.",
        "Положите Книгу Теней на её место."
      ],
      "de": [
        "Das Buch der Schatten hat einen Platz auf dem Tisch.",
        "Prüft den Platz für das Buch auf dem Ritualtisch.",
        "Legt das Buch der Schatten auf seinen Platz."
      ]
    },
    "facts": "У Книги Теней есть своё место на столе. Проверьте место для книги на ритуальном столе. Положите Книгу Теней на её место.",
    "signs": "Книга Теней · Buch der Schatten",
    "difficulty": "Команда ищет предмет или его место."
  }
]$cards$::jsonb) item
  WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(b.cards) old WHERE old->>'id'=item->>'id')
), revision=revision+1 FROM games g JOIN rooms r ON r.id=g.room_id
WHERE b.game_id=g.id AND lower(r.name)='krampus house';
