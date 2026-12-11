ALTER TABLE krampus_radio_draft ADD COLUMN guide_memory jsonb;
WITH guide AS (SELECT $guide${
  "knife": [
    {
      "done": {
        "ru": "Мы нашли звёздную карту",
        "de": "Wir haben die Sternkarte gefunden",
        "en": "We found the star map"
      },
      "ask": {
        "ru": "Карта звёзд уже у вас?",
        "de": "Habt ihr die Sternkarte schon gefunden?",
        "en": "Have you found the star map yet?"
      },
      "hint": {
        "ru": "Сравните размеры звёзд на потолке. Для следующего шага понадобится звёздная карта из клетки.",
        "de": "Vergleicht die Größe der Sterne an der Decke. Für den nächsten Schritt braucht ihr die Sternkarte aus dem Gitter.",
        "en": "Compare the sizes of the stars overhead. For the next step you need the star map from the cage."
      }
    },
    {
      "done": {
        "ru": "Мы выбрали пять крупных звёзд",
        "de": "Wir haben die fünf größten Sterne ausgewählt",
        "en": "We picked out the five biggest stars"
      },
      "ask": {
        "ru": "Вы уже выбрали пять самых крупных звёзд?",
        "de": "Habt ihr die fünf größten Sterne schon ausgewählt?",
        "en": "Have you picked out the five largest stars yet?"
      },
      "hint": {
        "ru": "Выберите пять самых крупных звёзд на потолке и найдите их на карте.",
        "de": "Wählt die fünf größten Sterne an der Decke aus und sucht sie auf der Karte.",
        "en": "Pick the five largest stars overhead and find them on the map."
      }
    },
    {
      "done": {
        "ru": "У нас уже есть буквы со звёздной карты",
        "de": "Wir haben die Buchstaben von der Sternkarte schon",
        "en": "We already have the letters from the star map"
      },
      "ask": {
        "ru": "Вы уже нашли буквы, соответствующие этим звёздам?",
        "de": "Habt ihr die Buchstaben zu diesen Sternen schon gefunden?",
        "en": "Have you found the letters for those stars?"
      },
      "hint": {
        "ru": "Посмотрите, какая буква на карте соответствует каждой выбранной звезде.",
        "de": "Lest auf der Karte zu jedem ausgewählten Stern den passenden Buchstaben ab.",
        "en": "Read the matching letter on the map for each star you picked."
      }
    },
    {
      "done": {
        "ru": "Из букв у нас получилось слово",
        "de": "Wir haben aus den Buchstaben ein Wort gebildet",
        "en": "We made a word from the letters"
      },
      "ask": {
        "ru": "Из букв уже получилось слово?",
        "de": "Ergeben eure Buchstaben schon ein Wort?",
        "en": "Have you made a word from the letters?"
      },
      "hint": {
        "ru": "Найдите в книге, как читать эти буквы, и составьте из них слово.",
        "de": "Schlagt im Buch nach, wie man diese Buchstaben liest, und bildet daraus ein Wort.",
        "en": "Look in the book for how to read those letters, then form a word."
      }
    },
    {
      "done": {
        "ru": "Мы выставили слово на цилиндре",
        "de": "Wir haben das Wort am Zylinder eingestellt",
        "en": "We set the word on the cylinder"
      },
      "ask": {
        "ru": "Вы уже выставили слово на цилиндре?",
        "de": "Habt ihr das Wort schon am Zylinder eingestellt?",
        "en": "Have you set the word on the cylinder?"
      },
      "hint": {
        "ru": "Выставьте полученное слово на кольцах буквенного цилиндра.",
        "de": "Stellt das gefundene Wort auf den Buchstabenringen des Zylinders ein.",
        "en": "Set the word on the letter rings of the cylinder."
      }
    }
  ],
  "grid": [
    {
      "done": {
        "ru": "Мы нащупали подвижную часть решётки",
        "de": "Wir haben den beweglichen Gitterstab gefunden",
        "en": "We found the loose bar"
      },
      "ask": {
        "ru": "Подвижная часть уже нашлась?",
        "de": "Habt ihr den beweglichen Teil schon gefunden?",
        "en": "Have you found the part that moves?"
      },
      "hint": {
        "ru": "Проверьте прутья справа внизу. Какой из них поддаётся?",
        "de": "Prüft die Stäbe unten rechts. Welcher lässt sich bewegen?",
        "en": "Check the bars at the bottom right. Which one moves?"
      }
    },
    {
      "done": {
        "ru": "Мы подвигали прутья в разном порядке",
        "de": "Wir haben die Stäbe in verschiedener Reihenfolge bewegt",
        "en": "We moved the bars in different orders"
      },
      "ask": {
        "ru": "Вы уже меняли порядок движений?",
        "de": "Habt ihr die Reihenfolge der Bewegungen schon verändert?",
        "en": "Have you tried changing the order?"
      },
      "hint": {
        "ru": "Попробуйте двигать подвижные части в другом порядке и посмотрите, открылся ли лаз.",
        "de": "Bewegt die Teile in einer anderen Reihenfolge und prüft den Durchgang.",
        "en": "Move the pieces in a different order and check the passage."
      }
    }
  ],
  "ankh": [
    {
      "done": {
        "ru": "Мы нащупали верёвку в пасти",
        "de": "Wir haben die Schnur im Maul ertastet",
        "en": "We felt a cord inside the mouth"
      },
      "ask": {
        "ru": "Верёвку уже нащупали?",
        "de": "Habt ihr die Schnur schon ertastet?",
        "en": "Have you felt the cord yet?"
      },
      "hint": {
        "ru": "Проверьте, что можно нащупать в глубине пасти медведя.",
        "de": "Tastet im Maul des Bären nach der Schnur.",
        "en": "Feel inside the bear’s mouth for the cord."
      }
    },
    {
      "done": {
        "ru": "Мы уже потянули за верёвку",
        "de": "Wir haben schon an der Schnur gezogen",
        "en": "We already pulled the rope"
      },
      "ask": {
        "ru": "За верёвку уже потянули?",
        "de": "Habt ihr schon an der Schnur gezogen?",
        "en": "Have you pulled the cord yet?"
      },
      "hint": {
        "ru": "Потяните за найденную верёвку и посмотрите на подставку медведя.",
        "de": "Zieht an der gefundenen Schnur und beobachtet den Sockel des Bären.",
        "en": "Pull the cord you found and watch the bear’s pedestal."
      }
    },
    {
      "done": {
        "ru": "Мы осмотрели подставку у медведя",
        "de": "Wir haben den Sockel des Bären untersucht",
        "en": "We checked the bear’s pedestal"
      },
      "ask": {
        "ru": "Подставку уже осмотрели со всех сторон?",
        "de": "Habt ihr den Sockel schon von allen Seiten angesehen?",
        "en": "Have you checked all sides of the pedestal?"
      },
      "hint": {
        "ru": "Осмотрите подставку со всех сторон. Если появилась находка, сравните её форму с местами на столе.",
        "de": "Schaut euch den Sockel von allen Seiten an. Vergleicht die Form eines Fundstücks mit den Plätzen am Tisch.",
        "en": "Look around every side of the pedestal. If you find something, compare its shape with the spaces on the table."
      }
    }
  ],
  "crystal": [
    {
      "done": {
        "ru": "Мы нашли знак на маске",
        "de": "Wir haben das Zeichen auf der Maske gefunden",
        "en": "We found the mark on the mask"
      },
      "ask": {
        "ru": "Вы нашли маску с подходящим знаком?",
        "de": "Habt ihr die Maske mit dem passenden Zeichen gefunden?",
        "en": "Have you found the mask with the matching mark?"
      },
      "hint": {
        "ru": "Сравните знак на вашей находке со знаками на масках.",
        "de": "Vergleicht das Zeichen auf eurem Fundstück mit den Zeichen der Masken.",
        "en": "Compare the mark on your find with the marks on the masks."
      }
    },
    {
      "done": {
        "ru": "Мы услышали заклинание маски",
        "de": "Wir haben den Spruch der Maske gehört",
        "en": "We heard the spell from the mask"
      },
      "ask": {
        "ru": "Вы уже слышали слова маски?",
        "de": "Habt ihr den Spruch der Maske schon gehört?",
        "en": "Have you heard the mask speak yet?"
      },
      "hint": {
        "ru": "Приложите находку к маске с подходящим знаком и прислушайтесь к словам.",
        "de": "Haltet euer Fundstück an die Maske mit dem passenden Zeichen und hört auf die Worte.",
        "en": "Hold your find to the mask with the matching mark and listen to the words."
      }
    },
    {
      "done": {
        "ru": "Мы нашли заклинание в книге",
        "de": "Wir haben den Spruch im Buch gefunden",
        "en": "We found the spell in the book"
      },
      "ask": {
        "ru": "Уже нашли услышанные слова в книге?",
        "de": "Habt ihr die gehörten Worte im Buch gefunden?",
        "en": "Have you found those words in the book?"
      },
      "hint": {
        "ru": "Откройте книгу и найдите запись, совпадающую со словами маски.",
        "de": "Sucht im Buch den Eintrag, der zu den Worten der Maske passt.",
        "en": "Look in the book for the entry matching the mask’s words."
      }
    }
  ],
  "tiles": [
    {
      "done": {
        "ru": "Мы нашли страницу с рунами",
        "de": "Wir haben die Buchseite mit den Runen gefunden",
        "en": "We found the page with the runes"
      },
      "ask": {
        "ru": "Страница с образцом уже открыта?",
        "de": "Habt ihr die Seite mit der Vorlage schon offen?",
        "en": "Do you have the page with the pattern open?"
      },
      "hint": {
        "ru": "Найдите в книге заклинание, которое произнесла маска. Сверьте порядок этих знаков с плитками на поле.",
        "de": "Sucht den Spruch der Maske im Buch und schaut euch die Runen daneben an.",
        "en": "Find the mask’s spell in the book and look at the runes beside it."
      }
    },
    {
      "done": {
        "ru": "Мы собрали руны как на странице",
        "de": "Wir haben die Runen wie auf der Buchseite angeordnet",
        "en": "We arranged the runes to match the page"
      },
      "ask": {
        "ru": "Плитки уже стоят как на странице?",
        "de": "Liegen die Plättchen schon wie auf der Buchseite?",
        "en": "Do the tiles already match the page?"
      },
      "hint": {
        "ru": "Сдвигайте плитки, пока порядок рун не совпадёт с образцом на странице.",
        "de": "Verschiebt die Plättchen, bis die Runen so liegen wie auf der Buchseite.",
        "en": "Slide the tiles until the runes match the pattern on the page."
      }
    }
  ],
  "cup": [
    {
      "done": {
        "ru": "Мы прочитали название зелья",
        "de": "Wir haben den Namen des Tranks gelesen",
        "en": "We read the name of the potion"
      },
      "ask": {
        "ru": "Название зелья уже видно?",
        "de": "Seht ihr den Namen des Tranks schon?",
        "en": "Can you see the potion’s name yet?"
      },
      "hint": {
        "ru": "Выньте пестик из ступы и прочитайте, что появилось в котле.",
        "de": "Nehmt den Stößel aus dem Mörser und lest, was im Kessel erscheint.",
        "en": "Take the pestle out of the mortar and read what appears in the cauldron."
      }
    },
    {
      "done": {
        "ru": "Мы нашли рецепт в книге",
        "de": "Wir haben das Rezept im Buch gefunden",
        "en": "We found the recipe in the book"
      },
      "ask": {
        "ru": "Рецепт уже открыт?",
        "de": "Habt ihr das Rezept schon offen?",
        "en": "Do you have the recipe open?"
      },
      "hint": {
        "ru": "По названию зелья найдите в книге его рецепт.",
        "de": "Sucht im Buch nach dem Rezept für diesen Trank.",
        "en": "Use the potion’s name to find its recipe in the book."
      }
    },
    {
      "done": {
        "ru": "Мы взвесили все ингредиенты",
        "de": "Wir haben alle Zutaten gewogen",
        "en": "We weighed all the ingredients"
      },
      "ask": {
        "ru": "У вас уже есть результаты взвешивания?",
        "de": "Habt ihr die Gewichte schon ermittelt?",
        "en": "Do you have the weights yet?"
      },
      "hint": {
        "ru": "Взвесьте ингредиенты из рецепта. Посмотрите на первую цифру каждого веса.",
        "de": "Wiegt die Zutaten aus dem Rezept und lest jeweils die erste Ziffer des Gewichts ab.",
        "en": "Weigh the ingredients in the recipe and read the first digit of each weight."
      }
    }
  ],
  "elements": [
    {
      "done": {
        "ru": "Мы нашли картину со стихиями",
        "de": "Wir haben das Bild mit den Elementen gefunden",
        "en": "We found the picture of the elements"
      },
      "ask": {
        "ru": "Картину в клетке уже рассмотрели?",
        "de": "Habt ihr das Bild im Gitter schon angesehen?",
        "en": "Have you examined the picture in the cage?"
      },
      "hint": {
        "ru": "Найдите на картине в клетке знак той же стихии, что на диске.",
        "de": "Sucht auf dem Bild im Gitter das Element, das zum Zeichen der Scheibe passt.",
        "en": "On the picture in the cage, find the element matching the symbol on the dial."
      }
    },
    {
      "done": {
        "ru": "Мы нашли цифру для диска",
        "de": "Wir haben die Zahl für die Scheibe gefunden",
        "en": "We found the numeral for the dial"
      },
      "ask": {
        "ru": "Нашли цифру рядом с этой стихией?",
        "de": "Habt ihr die Zahl zu diesem Element gefunden?",
        "en": "Have you found the numeral for this element?"
      },
      "hint": {
        "ru": "Прочитайте римскую цифру у этой стихии и выставьте её на соответствующем диске.",
        "de": "Lest die römische Zahl beim Element ab und stellt sie an der passenden Scheibe ein.",
        "en": "Read the Roman numeral beside the element and set the matching dial to it."
      }
    }
  ],
  "tooth": [
    {
      "done": {
        "ru": "Мы нашли промежуток между зубами",
        "de": "Wir haben die Lücke im Gebiss gefunden",
        "en": "We found the gap between the teeth"
      },
      "ask": {
        "ru": "Видите промежуток между соседними зубами?",
        "de": "Seht ihr die Lücke zwischen den Zähnen?",
        "en": "Can you see the gap between the teeth?"
      },
      "hint": {
        "ru": "Сравните промежуток в зубном ряду с формой вашей находки.",
        "de": "Vergleicht die Lücke im Gebiss mit der Form eures Fundstücks.",
        "en": "Compare the gap between the teeth with the shape of your find."
      }
    },
    {
      "done": {
        "ru": "Мы вставили зуб",
        "de": "Wir haben den Zahn eingesetzt",
        "en": "We inserted the tooth"
      },
      "ask": {
        "ru": "Находку уже установили в промежуток?",
        "de": "Habt ihr das Fundstück schon in die Lücke eingesetzt?",
        "en": "Have you fitted your find into the gap?"
      },
      "hint": {
        "ru": "Установите подходящую находку и проверьте ящик в ножке стола.",
        "de": "Setzt das passende Fundstück ein und prüft die Schublade im Tischbein.",
        "en": "Fit the matching piece into the gap and check the drawer in the table leg."
      }
    }
  ],
  "book": [
    {
      "done": {
        "ru": "Мы нашли книгу на столе",
        "de": "Wir haben das Buch auf dem Tisch gefunden",
        "en": "We found the book on the table"
      },
      "ask": {
        "ru": "Книга уже перед вами?",
        "de": "Liegt das Buch schon vor euch?",
        "en": "Do you have the book in front of you?"
      },
      "hint": {
        "ru": "Посмотрите на стол возле светящегося луча. Откройте лежащую там книгу.",
        "de": "Schaut auf den Tisch neben dem leuchtenden Strahl und öffnet das Buch dort.",
        "en": "Look beside the glowing ray on the table and open the book there."
      }
    },
    {
      "done": {
        "ru": "Мы нашли запись в книге",
        "de": "Wir haben den passenden Eintrag gefunden",
        "en": "We found the entry in the book"
      },
      "ask": {
        "ru": "Вы нашли запись по своей зацепке?",
        "de": "Habt ihr den Eintrag zu eurem Hinweis gefunden?",
        "en": "Have you found the entry for your clue?"
      },
      "hint": {
        "ru": "Ищите запись по тому, что команда уже услышала или прочла в комнате.",
        "de": "Sucht den Eintrag zu dem, was ihr im Raum schon gehört oder gelesen habt.",
        "en": "Look for the entry matching something you have heard or read in the room."
      }
    }
  ],
  "ritual-table": [
    {
      "done": {
        "ru": "Мы осмотрели пустые места на столе",
        "de": "Wir haben die freien Plätze am Tisch angesehen",
        "en": "We examined the empty spaces on the table"
      },
      "ask": {
        "ru": "Свободные места на столе уже осмотрели?",
        "de": "Habt ihr euch die freien Plätze schon angesehen?",
        "en": "Have you examined the empty spaces?"
      },
      "hint": {
        "ru": "Сравните контур одного свободного места с формой уже найденных предметов.",
        "de": "Vergleicht den Umriss eines freien Platzes mit der Form eurer Fundstücke.",
        "en": "Compare the outline of one empty space with the shapes of the items you have found."
      }
    },
    {
      "done": {
        "ru": "Мы расставили предметы по форме",
        "de": "Wir haben die Gegenstände nach ihrer Form eingesetzt",
        "en": "We placed the objects in the matching spaces"
      },
      "ask": {
        "ru": "Все найденные предметы уже на подходящих местах?",
        "de": "Liegen eure Fundstücke schon auf den passenden Plätzen?",
        "en": "Are your finds already in the matching spaces?"
      },
      "hint": {
        "ru": "Поставьте подходящий предмет на место той же формы. Посмотрите, какие места остались свободны.",
        "de": "Legt einen passenden Gegenstand auf seinen Umriss und schaut, welche Plätze frei bleiben.",
        "en": "Place the matching object in its outline and check which spaces remain empty."
      }
    }
  ],
  "lid": [
    {
      "done": {
        "ru": "Мы увидели что крышка поднялась",
        "de": "Wir haben gesehen dass die Tischplatte hochgefahren ist",
        "en": "We saw the tabletop rise"
      },
      "ask": {
        "ru": "Крышка уже поднялась?",
        "de": "Ist die Tischplatte schon hochgefahren?",
        "en": "Has the tabletop already risen?"
      },
      "hint": {
        "ru": "Проверьте, все ли пять мест на столе заняты. Посмотрите на крышку.",
        "de": "Prüft die fünf Plätze am Tisch und beobachtet die Tischplatte.",
        "en": "Check the five spaces on the table and watch the tabletop."
      }
    },
    {
      "done": {
        "ru": "Мы осмотрели открывшееся отделение",
        "de": "Wir haben das geöffnete Fach untersucht",
        "en": "We inspected the open compartment"
      },
      "ask": {
        "ru": "Открывшееся отделение уже осмотрели?",
        "de": "Habt ihr das geöffnete Fach schon untersucht?",
        "en": "Have you checked the open compartment?"
      },
      "hint": {
        "ru": "Осмотрите пространство, которое стало доступно под крышкой.",
        "de": "Untersucht das Fach, das unter der Tischplatte zugänglich geworden ist.",
        "en": "Examine the compartment that became accessible under the tabletop."
      }
    }
  ]
}$guide$::jsonb AS guides, $ends${"knife": {"ru": "Проверьте, открылся ли буквенный цилиндр.", "de": "Prüft, ob sich der Buchstabenzylinder öffnen lässt.", "en": "Check whether the letter cylinder opens."}, "grid": {"ru": "Проверьте, свободен ли лаз за решёткой.", "de": "Prüft den Durchgang hinter dem Gitter.", "en": "Check the passage behind the bars."}, "ankh": {"ru": "Если нашли предмет у подставки, сравните его с очертаниями свободных мест на столе.", "de": "Vergleicht ein Fundstück vom Sockel mit den freien Umrissen am Tisch.", "en": "Compare anything you found at the pedestal with the empty outlines on the table."}, "tooth": {"ru": "Осмотрите ящик в ножке стола.", "de": "Seht in der Schublade im Tischbein nach.", "en": "Look inside the drawer in the table leg."}, "crystal": {"ru": "Сравните порядок рун на найденной странице с полем подвижных плиток.", "de": "Vergleicht die Runenfolge auf der gefundenen Seite mit dem Schiebefeld.", "en": "Compare the rune sequence on that page with the sliding tiles."}, "tiles": {"ru": "Проверьте правый сундук на столе. Если поле совпадает, а сундук закрыт, сообщите оператору.", "de": "Prüft die rechte Truhe am Tisch. Stimmt das Muster und bleibt sie zu, meldet euch bei der Spielleitung.", "en": "Check the right-hand chest on the table. If the pattern matches and it stays shut, tell the operator."}, "cup": {"ru": "Возьмите первую цифру каждого веса в порядке рецепта и проверьте кодовый замок сундука.", "de": "Nehmt die erste Ziffer jedes Gewichts in der Reihenfolge des Rezepts und probiert den Zahlencode an der Truhe.", "en": "Take the first digit of each weight in recipe order and try the code on the chest."}, "elements": {"ru": "Сверьте с картиной остальные диски. Когда выставлены все четыре, взгляните на потолок.", "de": "Vergleicht die übrigen Scheiben mit dem Bild. Sind alle vier eingestellt, schaut zur Decke.", "en": "Check the other dials against the picture. Once all four are set, look overhead."}, "book": {"ru": "Что именно вы нашли на странице?", "de": "Was genau habt ihr auf der Seite gefunden?", "en": "What did you find on that page?"}, "ritual-table": {"ru": "Проверьте оставшиеся места. Если заняты все пять, понаблюдайте за крышкой.", "de": "Prüft die übrigen Plätze. Sind alle fünf belegt, beobachtet die Tischplatte.", "en": "Check the remaining spaces. If all five are occupied, watch the tabletop."}, "lid": {"ru": "Посмотрите, где можно использовать находку из отделения.", "de": "Schaut, wo ihr den Fund aus dem Fach einsetzen könnt.", "en": "Look for where you can use the find from the compartment."}}$ends$::jsonb AS endings)
UPDATE krampus_radio_book b SET cards=(SELECT jsonb_agg(CASE WHEN guides ? (card->>'id') AND NOT card ? 'guide' THEN card || jsonb_build_object('guide',guides->(card->>'id'),'guideEnd',endings->(card->>'id')) ELSE card END ORDER BY pos) FROM jsonb_array_elements(b.cards) WITH ORDINALITY AS c(card,pos)), revision=b.revision+1 FROM guide,games g JOIN rooms r ON r.id=g.room_id WHERE b.game_id=g.id AND lower(r.name)='krampus house';
