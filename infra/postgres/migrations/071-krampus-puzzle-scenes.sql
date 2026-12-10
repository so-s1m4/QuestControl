-- Player descriptions are part of the location's editable book. Keep custom hints and recordings.
CREATE FUNCTION pg_temp.krampus_add_scene(card jsonb, scene jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE lang text; i integer;
BEGIN
  IF card->>'id'='book' THEN
    card := card || jsonb_build_object('placementHint',jsonb_strip_nulls(jsonb_build_object(
      'ru',card#>'{levels,ru,0}','de',card#>'{levels,de,0}','en',card#>'{levels,en,0}')));
  END IF;
  IF scene ? 'stock' THEN
    FOREACH lang IN ARRAY ARRAY['ru','de','en'] LOOP
      FOR i IN 0..2 LOOP
        IF card#>ARRAY['levels',lang,i::text] = scene#>ARRAY['stock',lang,i::text]
          AND card#>>ARRAY['recordings',lang,i::text] IS NULL THEN
          card := jsonb_set(card,ARRAY['levels',lang,i::text],scene#>ARRAY['levels',lang,i::text]);
        END IF;
      END LOOP;
    END LOOP;
  END IF;
  RETURN card || jsonb_build_object('scene',scene->'scene','observations',
    coalesce(card->'observations','[]') || (scene->'observations'));
END $$;

WITH additions AS (SELECT $scenes$
{
  "grid": {
    "scene": "Перед командой решётка с прутьями, за которой находится лаз. Игрок может сказать «клетка», «металлические палки», «проход за прутьями».\nСправа внизу у решётки есть подвижные части. Увидеть их, пошевелить одну и подобрать последовательность — разные точки прохождения.\nЕсли часть уже двигали, следующий вопрос про порядок движений. После открытия лаза команда может перейти к другой загадке.\nКартина в клетке используется также для дисков стихий и звёздной карты. Слова про клетку сами по себе не подтверждают, что лаз закрыт.",
    "observations": [
      {
        "clues": [
          "прут шата",
          "палк решет двига",
          "нижн прут",
          "wackel stab",
          "gitterstab locker",
          "loose bar",
          "bottom bar",
          "Один из нижних прутьев у нас шатается.",
          "Eine der Stangen unten lässt sich hin und her bewegen.",
          "One of the metal bars at the bottom wiggles."
        ],
        "hintLevel": 2
      },
      {
        "clues": [
          "железяк проход",
          "проход прут",
          "палк застря",
          "eisenstang weg",
          "metallstang",
          "absperr gitter",
          "hinter stangen",
          "trapped rods",
          "metal poles blocking",
          "Какие-то железяки перегораживают нам путь.",
          "Da sind lauter Stäbe zwischen uns und dem Durchgang.",
          "We are stuck behind a row of metal poles."
        ]
      }
    ]
  },
  "ankh": {
    "scene": "У головы медведя видна раскрытая пасть. Глубокое отверстие в горле и промежуток в зубном ряду относятся к разным действиям.\nВ глубине пасти можно нащупать шнур, верёвку или то, что игрок назовёт «верёвочкой». Увидеть отверстие, нащупать шнур и потянуть его — три разных состояния.\nПосле натяжения проверяют подставку у медведя: оттуда должен выпасть предмет. Срабатывание входа верёвки сохраняется после отпускания и не подтверждает выдачу.\nКогда команда описывает находку у подставки, можно сопоставить форму с местом на столе. Название находки заранее не произносится.",
    "observations": [
      {
        "clues": [
          "нащуп шнур",
          "нащуп верев",
          "внутр веревоч",
          "что-то мягк паст",
          "schnur ertast",
          "seil gefühlt",
          "felt cord",
          "felt string",
          "Внутри у мишки я нащупал какой-то шнурок.",
          "Ich spüre tief im Bärenmaul eine Schnur.",
          "I can feel a bit of string inside the bear."
        ],
        "hintLevel": 2
      },
      {
        "clues": [
          "внизу пуст",
          "внизу ничег",
          "unten leer",
          "unten nichts",
          "nothing below",
          "empty underneath"
        ],
        "next": {
          "ru": "Если верёвку уже потянули, а у подставки пусто, сообщите оператору.",
          "de": "Wenn ihr schon gezogen habt und am Sockel nichts liegt, sagt der Spielleitung Bescheid.",
          "en": "If you already pulled the rope and the base is empty, tell the operator."
        },
        "contextOnly": true,
        "ask": {
          "ru": "Под каким предметом вы смотрите?",
          "de": "Unter welchem Gegenstand schaut ihr nach?",
          "en": "Which object are you looking underneath?"
        },
        "afterSensor": [
          "rope",
          "pulledRope"
        ]
      },
      {
        "clues": [
          "нашли крест",
          "нашли анкх",
          "нашли анг",
          "выпал крест",
          "выпал анкх",
          "держим крест",
          "kreuz gefunden",
          "ankh gefunden",
          "found cross",
          "found ankh",
          "Что-то выпало из подставки, похоже на крест с петлёй.",
          "Aus dem Sockel ist etwas herausgefallen, es sieht wie ein Kreuz mit einer Schlaufe aus.",
          "Something fell from the base. It looks like a cross with a loop."
        ],
        "next": {
          "de": "Falls etwas herausgefallen ist, schaut auf seine Form. Wo habt ihr diesen Umriss gesehen?",
          "en": "If something fell out, look at its shape. Where have you seen that outline?",
          "ru": "Если что-то выпало, рассмотрите форму находки. Где вы видели похожее очертание?"
        },
        "afterSensor": [
          "rope",
          "pulledRope"
        ]
      }
    ]
  },
  "tooth": {
    "scene": "На голове медведя можно заметить пропуск в ряду зубов. Игроки могут описать пустую ямку в челюсти, недостающий клык или острый предмет в руке.\nЗуб находят в буквенном криптексе после загадки со звёздной картой. Его форму можно сопоставить с промежутком в пасти.\nКогда зуб установлен, механизм должен освободить ящик в ножке стола. Геркон подтверждает установку; состояние ящика и его содержимое игрок проверяет отдельно.\nОтверстие глубоко в горле ведёт к ветке с верёвкой. Пустое место между соседними зубами ведёт к этой карточке.",
    "observations": [
      {
        "clues": [
          "дырк челюст",
          "дыр челюст",
          "промежут зуб",
          "щель зуб",
          "пробел зуб",
          "между клык",
          "lücke zähn",
          "lücke gebiss",
          "zahnlücke",
          "gap teeth",
          "gap jaw",
          "Между двумя зубами у него пустое место.",
          "Da ist eine Lücke zwischen den Zähnen.",
          "There is a gap between two teeth in the jaw."
        ],
        "hintLevel": 1
      },
      {
        "clues": [
          "выпал клык",
          "остр криптекс",
          "zahn kryptex",
          "fang cylinder",
          "Из цилиндра выпала какая-то острая штука, похожая на клык.",
          "Aus dem Buchstabenzylinder kam ein spitzer Zahn.",
          "The letter cylinder opened and we found something shaped like a fang."
        ],
        "next": {
          "ru": "Сравните форму находки с промежутком в пасти медведя.",
          "de": "Vergleicht die Form eures Fundes mit der Lücke im Gebiss des Bären.",
          "en": "Compare the shape of your find with the gap in the bear’s teeth."
        }
      }
    ]
  },
  "elements": {
    "scene": "На стенах висят круглые поворотные диски со знаками стихий и римскими числами. Игроки называют их колёсами, крутилками, циферблатами или часами.\nДля дисков используют картину в клетке. На ней сопоставляют стихию с римской цифрой, затем выставляют соответствующий диск.\nДвижение отдельного диска и совпадение его положения отслеживаются разными входами. Все четыре верных положения открывают следующий ориентир — звёздное небо при ультрафиолете.\nЧетыре выставленные крутилки и четыре установленных предмета на столе относятся к разным механизмам.",
    "observations": [
      {
        "clues": [
          "крутилк стен",
          "час римск",
          "циферблат",
          "колес римск",
          "scheib römisch",
          "uhren wand",
          "roman dials",
          "clocks wall",
          "На стене какие-то часы с палочками вместо цифр.",
          "An der Wand hängen drehbare Zifferblätter mit römischen Zahlen.",
          "The dials on the wall have Roman numerals."
        ],
        "hintLevel": 1
      },
      {
        "clues": [
          "картин стихи",
          "огонь римск",
          "вода римск",
          "bild element",
          "feuer römisch",
          "painting elements",
          "picture roman",
          "На картине в клетке у огня и воды видны цифры.",
          "Auf dem Bild im Gitter sehe ich Zahlen bei den Elementen.",
          "The picture in the cage has numbers by the elements."
        ],
        "hintLevel": 2
      },
      {
        "clues": [
          "четыре сто",
          "четыре постав",
          "четыре уже",
          "4 уже",
          "vier stehen",
          "vier schon",
          "four already",
          "four in place"
        ],
        "next": {
          "ru": "Сверьте все четыре положения с символами на картине в клетке.",
          "de": "Vergleicht alle vier Einstellungen mit den Symbolen auf dem Bild im Gitter.",
          "en": "Compare all four settings with the symbols in the picture in the cage."
        },
        "contextOnly": true,
        "ask": {
          "ru": "Вы про четыре предмета на столе или про четыре диска на стене?",
          "de": "Meint ihr vier Gegenstände auf dem Tisch oder die vier Scheiben an der Wand?",
          "en": "Do you mean four objects on the table or the four dials on the wall?"
        },
        "replies": [
          "диск",
          "стен",
          "колес",
          "scheib",
          "wand",
          "dial",
          "wall"
        ]
      }
    ]
  },
  "knife": {
    "scene": "На потолке светятся звёзды разного размера. Игрок может назвать их светящимися точками, огоньками или созвездием.\nНа карте в клетке звёздам соответствуют греческие буквы. Сопоставляют пять самых крупных звёзд, в книге ищут способ прочитать буквы.\nПолученное слово вводят на буквенном цилиндре — криптексе. Игрок может называть его трубкой, роликом, замком с колечками или барабаном с буквами.\nВ криптексе находится зуб для следующего действия у медведя. Нож находится в ящике ножки стола; до соответствующего этапа находки не называют.",
    "observations": [
      {
        "clues": [
          "огоньк потол",
          "точк над голов",
          "звезд размер",
          "funkel decke",
          "punkte über köpfen",
          "spots ceiling",
          "lights overhead",
          "Над головой точки разной величины, что с ними делать?",
          "Über uns funkeln unterschiedlich große Punkte.",
          "The lights overhead seem to be different sizes."
        ],
        "hintLevel": 1
      },
      {
        "clues": [
          "цилиндр букв",
          "барабан букв",
          "трубк букв",
          "криптекс",
          "букв звезд",
          "stern buchstab",
          "buchstabenzylinder",
          "ringe buchstab",
          "letter cylinder",
          "letter rings",
          "На трубке крутятся колечки с буквами.",
          "Wir haben einen Zylinder mit drehbaren Buchstabenringen.",
          "There are spinning letter rings on this tube."
        ],
        "next": {
          "ru": "Какое слово складывается из букв, которые вы сопоставили со звёздами?",
          "de": "Welches Wort ergeben die Buchstaben, die ihr den Sternen zugeordnet habt?",
          "en": "What word do the letters you matched to the stars form?"
        },
        "follow": {
          "ru": "Попробуйте это слово на кольцах цилиндра.",
          "de": "Probiert das Wort auf den Ringen des Zylinders aus.",
          "en": "Try that word on the rings of the cylinder."
        }
      },
      {
        "clues": [
          "звезд потол",
          "звезд наверх",
          "звезд неб",
          "stern decke",
          "stars overhead"
        ],
        "hintLevel": 1
      },
      {
        "clues": [
          "код",
          "шифр",
          "code",
          "passwort"
        ],
        "contextOnly": true,
        "ask": {
          "ru": "На вашем замке цифры или буквы?",
          "de": "Hat euer Schloss Ziffern oder Buchstaben?",
          "en": "Does your lock have numbers or letters?"
        },
        "replies": [
          "букв",
          "буквен",
          "buchstab",
          "letter"
        ]
      },
      {
        "clues": [
          "там светит",
          "что светит",
          "leuchtet da",
          "etwas leuchtet",
          "something glowing",
          "it glows"
        ],
        "contextOnly": true,
        "ask": {
          "ru": "Где вы видите свет — на потолке, на столе или на лице маски?",
          "de": "Wo seht ihr das Licht – an der Decke, auf dem Tisch oder im Gesicht der Maske?",
          "en": "Where is the light — on the ceiling, on the table, or on the face of a mask?"
        },
        "replies": [
          "потол",
          "верх",
          "deck",
          "oben",
          "ceiling",
          "overhead"
        ]
      }
    ]
  },
  "crystal": {
    "scene": "У одной из масок светятся глаза и есть знак. Во время игры команда может заметить лицо с огоньками, узор на лбу или сходство знака с находкой.\nКоманда прикладывает анкх с подходящим знаком к маске. Она произносит заклинание; запись с услышанными словами ищут в книге на столе.\nНа нужной странице указан порядок рун. Этот порядок воспроизводят на подвижном поле пятнашек. После решения должен открыться правый сундук на столе с кристаллом.\nВход маски подтверждает её активацию. Он не подтверждает слышимость слов. Если маска молчит, вопрос передают оператору.",
    "observations": [
      {
        "clues": [
          "лицо глаз",
          "маск знак",
          "знак лбу",
          "gesicht augen",
          "zeichen maske",
          "glowing face",
          "symbol mask",
          "У этого лица светятся глаза и нарисован знакомый знак.",
          "Das Gesicht hat leuchtende Augen und ein vertrautes Zeichen.",
          "That face has glowing eyes and a familiar symbol."
        ],
        "hintLevel": 2
      },
      {
        "clues": [
          "маск прошептал",
          "маск сказал",
          "маск заговор",
          "слова книг услыш",
          "maske geflüstert",
          "maske gesprochen",
          "stimme buch",
          "mask whispered",
          "mask spoke",
          "heard words book",
          "Мы услышали от маски какие-то слова, где искать их дальше?",
          "Die Maske hat uns etwas zugeflüstert. Wo finden wir die Worte?",
          "The mask just whispered some words to us."
        ],
        "next": {
          "ru": "Сравните услышанные слова с записями в комнате.",
          "de": "Vergleicht die gehörten Worte mit den Aufzeichnungen im Raum.",
          "en": "Compare the words you heard with the writing in the room."
        },
        "follow": {
          "ru": "Найдите запись с теми же словами. Как в ней расположены знаки?",
          "de": "Sucht den Eintrag mit denselben Worten. Wie sind die Zeichen dort angeordnet?",
          "en": "Find the entry with the same words. How are its symbols arranged?"
        }
      },
      {
        "clues": [
          "там светит",
          "что светит",
          "leuchtet da",
          "etwas leuchtet",
          "something glowing",
          "it glows"
        ],
        "contextOnly": true,
        "ask": {
          "ru": "Где вы видите свет — на потолке, на столе или на лице маски?",
          "de": "Wo seht ihr das Licht – an der Decke, auf dem Tisch oder im Gesicht der Maske?",
          "en": "Where is the light — on the ceiling, on the table, or on the face of a mask?"
        },
        "replies": [
          "маск",
          "лиц",
          "mask",
          "gesicht",
          "face"
        ]
      },
      {
        "clues": [
          "приклад анг",
          "прикладыв анг",
          "приклад анк",
          "поднос крест маск",
          "поднес крест маск",
          "kreuz maske halte",
          "ankh maske halten",
          "hold cross mask",
          "У нас крест с петлёй. К какой маске его поднести?",
          "Wir haben ein Kreuz mit einer Schlaufe. An welche Maske halten wir es?",
          "We have a looped cross. Which mask do we hold it up to?"
        ],
        "hintLevel": 1
      }
    ]
  },
  "tiles": {
    "scene": "Поле пятнашек состоит из подвижных плиток с рунами. Игроки называют их квадратиками, костяшками, значками, иероглифами или ползунками.\nПосле слов маски находят соответствующее заклинание в книге. Расположение знаков на странице служит образцом для комбинации на поле.\nКогда игроки уже нашли страницу, им нужен перенос порядка со страницы на плитки. Если они лишь видят незнакомые знаки, сначала выясняют, где искать образец.\nПри решении должен открыться правый сундук с кристаллом. Контроллер видит порог входа пятнашек, но не расположение отдельных плиток и не фактическое открытие сундука.",
    "observations": [
      {
        "clues": [
          "двиг рун",
          "плитк рун",
          "квадрат знак",
          "двиг значк",
          "ползунк знак",
          "руны комбинац",
          "руны поряд",
          "rune schieb",
          "runenplättch verschieb",
          "runenkachel",
          "plättchen runen",
          "zeichen schieb",
          "sliding symbols",
          "move runes",
          "rune tiles",
          "Auf diesen Plättchen sind lauter Zeichen, die man verschieben kann.",
          "На квадратиках какие-то иероглифы, они двигаются.",
          "We can slide these little squares with strange writing on them."
        ]
      },
      {
        "clues": [
          "нашли заклин книг",
          "нашли слов книг",
          "нашли поряд рун",
          "руны страниц",
          "порядок страниц рун",
          "spruch buch gefunden",
          "runen seite",
          "found spell book",
          "runes page",
          "Мы нашли в книге слова маски и рисунок со знаками.",
          "Wir haben den Spruch der Maske im Buch gefunden.",
          "We found the mask’s words in the book beside a row of symbols."
        ],
        "hintLevel": 2
      },
      {
        "clues": [
          "комбинац рун",
          "пятнаш книг",
          "руны выклад",
          "руны вылож",
          "букв плитк",
          "runen anordn",
          "runenfolge",
          "rune sequence",
          "arrange runes"
        ],
        "hintLevel": 1
      },
      {
        "clues": [
          "сундук",
          "сундуч",
          "truhe",
          "chest"
        ],
        "contextOnly": true,
        "ask": {
          "ru": "На этом сундуке есть цифровой замок или вы пытаетесь открыть его с помощью рун?",
          "de": "Hat diese Truhe ein Zahlenschloss, oder versucht ihr sie mit den Runen zu öffnen?",
          "en": "Does this chest have a number lock, or are you trying to open it with the runes?"
        },
        "replies": [
          "рун",
          "плит",
          "run",
          "plätt",
          "tile"
        ]
      }
    ],
    "stock": {
      "de": [
        "Wie liegen die Teile des Schiebepuzzles gerade?",
        "Beschreibt der Spielleitung die Anordnung.",
        "Zeigt der Spielleitung, bei welchem Zug ihr feststeckt."
      ],
      "en": [
        "How are the sliding pieces arranged right now?",
        "Describe the arrangement to the game operator.",
        "Show the game operator which move has you stuck."
      ],
      "ru": [
        "Как сейчас расположены детали пятнашек?",
        "Опишите расположение деталей оператору.",
        "Покажите оператору, на каком ходе вы остановились."
      ]
    },
    "levels": {
      "ru": [
        "Откуда вы могли бы узнать порядок этих знаков?",
        "Сверьте слова маски с записью в книге. Как на странице расположены руны?",
        "Сдвигайте плитки так, чтобы порядок рун совпал с образцом на странице."
      ],
      "de": [
        "Wo könntet ihr die Reihenfolge dieser Zeichen finden?",
        "Vergleicht die Worte der Maske mit dem Eintrag im Buch. Wie stehen die Runen auf der Seite?",
        "Verschiebt die Plättchen, bis die Runen so angeordnet sind wie auf der Buchseite."
      ],
      "en": [
        "Where could you find the order of these symbols?",
        "Match the mask’s words to the entry in the book. How are the runes arranged on the page?",
        "Slide the tiles until the runes are in the same order as on the page."
      ]
    }
  },
  "cup": {
    "scene": "В котле варится зелье. Рядом ступа с пестиком, который игрок может назвать давилкой, палочкой, толкушкой или ручкой в миске.\nКогда из ступы вынимают пестик, в котле появляется название зелья. Игрок использует его для поиска рецепта в книге на столе.\nИнгредиенты рецепта взвешивают. Первые цифры полученных весов дают цифровой код сундука с кодовым замком. По одной фразе про сундук нельзя установить, о каком сундуке речь.\nВход ступы подтверждает состояние пестика. Он не видит показания весов, состав ингредиентов или то, открылся ли замок.",
    "observations": [
      {
        "clues": [
          "палк ступ",
          "толкуш миск",
          "палоч миск",
          "давилк",
          "stößel schale",
          "stab mörser",
          "stick bowl",
          "pestle bowl",
          "В миске лежит штука, которой обычно что-то толкут.",
          "In der Schale steckt ein Stab zum Zerstoßen.",
          "There is a stick for crushing things in a bowl."
        ],
        "hintLevel": 1
      },
      {
        "clues": [
          "рецепт книг",
          "назван зель",
          "цифр вес",
          "ингредиент взвес",
          "rezept buch",
          "name kessel",
          "gewicht zutat",
          "recipe book",
          "name cauldron",
          "weighed ingredients",
          "Мы нашли в книге рецепт того, что булькает в котле.",
          "Wir suchen im Buch das Rezept für das Gebräu.",
          "We found a recipe for what is bubbling in the pot."
        ],
        "hintLevel": 2
      },
      {
        "clues": [
          "взвесили всё",
          "взвесили все",
          "взвесил ингредиент",
          "получили вес",
          "gewichte abgelesen",
          "zutaten gewogen",
          "alles gewogen",
          "weighed everything",
          "weighed ingredients",
          "Мы уже взвесили все ингредиенты и записали веса.",
          "Wir haben alle Zutaten gewogen und die Gewichte notiert.",
          "We have weighed all the ingredients and written down the weights."
        ],
        "next": {
          "ru": "Посмотрите на первую цифру каждого из записанных весов. Какой код из них складывается?",
          "de": "Schaut auf die erste Ziffer jedes Gewichts. Welchen Code ergeben diese Ziffern?",
          "en": "Look at the first digit of each weight you recorded. What code do those digits give you?"
        },
        "afterSensor": [
          "mortar"
        ]
      },
      {
        "clues": [
          "сундук цифр",
          "цифров замок",
          "кодовый замок",
          "кодовый сундук",
          "zahlenschloss",
          "truhe ziffer",
          "number lock",
          "combination lock",
          "Сундук заперт на замок с цифрами.",
          "An dieser Truhe ist ein Zahlenschloss.",
          "This chest has a lock with numbers on it."
        ]
      },
      {
        "clues": [
          "код",
          "шифр",
          "code",
          "passwort"
        ],
        "contextOnly": true,
        "ask": {
          "ru": "На вашем замке цифры или буквы?",
          "de": "Hat euer Schloss Ziffern oder Buchstaben?",
          "en": "Does your lock have numbers or letters?"
        },
        "replies": [
          "цифр",
          "числ",
          "ziffer",
          "zahl",
          "digit",
          "number"
        ]
      },
      {
        "clues": [
          "сундук",
          "сундуч",
          "truhe",
          "chest"
        ],
        "contextOnly": true,
        "ask": {
          "ru": "На этом сундуке есть цифровой замок или вы пытаетесь открыть его с помощью рун?",
          "de": "Hat diese Truhe ein Zahlenschloss, oder versucht ihr sie mit den Runen zu öffnen?",
          "en": "Does this chest have a number lock, or are you trying to open it with the runes?"
        },
        "replies": [
          "цифр",
          "замок",
          "zahl",
          "ziffer",
          "number",
          "digit"
        ]
      }
    ]
  },
  "book": {
    "scene": "Книга Теней с начала игры уже стоит на ритуальном столе на своём месте. На столешнице рядом с книгой светится часть звезды.\nИгрок может видеть корешок, перелистывать страницы или заметить светящийся луч возле книги. Свет находится на поверхности стола.\nВ книге ищут нужную запись по уже найденному признаку — услышанному заклинанию, названию зелья или буквам со звёздной карты.\nСигнал места книги относится к ритуальному столу. Он не определяет, какая страница открыта и что команда уже прочитала.",
    "observations": [
      {
        "clues": [
          "луч книг",
          "звезд книг стол",
          "свет книг стол",
          "книг сразу стол",
          "neben buch leucht",
          "stern buch tisch",
          "buch liegt tisch",
          "glow beside book",
          "star book table",
          "book already table",
          "На столе рядом с книгой горит кусочек звезды.",
          "Neben dem Buch leuchtet ein Stück vom Stern auf der Tischplatte.",
          "Part of a star lights up on the tabletop beside the book."
        ]
      },
      {
        "clues": [
          "часть звезд стол",
          "кусоч звезд стол",
          "луч стол книг",
          "stern tischplatte buch",
          "ray tabletop book"
        ]
      },
      {
        "clues": [
          "там светит",
          "что светит",
          "leuchtet da",
          "etwas leuchtet",
          "something glowing",
          "it glows"
        ],
        "contextOnly": true,
        "ask": {
          "ru": "Где вы видите свет — на потолке, на столе или на лице маски?",
          "de": "Wo seht ihr das Licht – an der Decke, auf dem Tisch oder im Gesicht der Maske?",
          "en": "Where is the light — on the ceiling, on the table, or on the face of a mask?"
        },
        "replies": [
          "стол",
          "книг",
          "tisch",
          "buch",
          "table",
          "book"
        ]
      }
    ],
    "stock": {
      "de": [
        "Schaut euch den Umriss des freien Platzes auf dem Tisch an.",
        "Vergleicht den Umriss mit den Dingen, die ihr bereits gesehen habt.",
        "Legt den Fund mit der passenden Form an diese Stelle."
      ],
      "en": [
        "Look at the outline of the empty space on the table.",
        "Compare its outline with the things you have already seen.",
        "Place the object with the matching shape there."
      ],
      "ru": [
        "Присмотритесь к очертаниям пустого места на столе.",
        "Сравните этот контур с формой вещей, которые вы уже видели.",
        "Приложите находку похожей формы к этому месту."
      ]
    },
    "levels": {
      "ru": [
        "Книга уже на столе. Что из увиденного в комнате вы ищете на её страницах?",
        "Сравните то, что вы увидели или услышали, с записями в книге.",
        "Остановитесь на странице, где встречается тот же знак или слово."
      ],
      "de": [
        "Das Buch liegt schon auf dem Tisch. Was aus dem Raum sucht ihr auf seinen Seiten?",
        "Vergleicht das, was ihr gesehen oder gehört habt, mit den Einträgen im Buch.",
        "Sucht die Seite, auf der dasselbe Zeichen oder Wort vorkommt."
      ],
      "en": [
        "The book is already on the table. What from the room are you looking for in its pages?",
        "Compare what you saw or heard with the entries in the book.",
        "Look for the page with the same symbol or word."
      ]
    }
  },
  "ritual-table": {
    "scene": "На ритуальном столе пять мест для предметов; возле уже установленной книги видна светящаяся часть звезды. Подсветка столешницы отличается от звёзд на потолке.\nВходы по порядку соответствуют предметам — кристалл, книга, кубок, нож, анкх. Низкий уровень означает занятое место. Каждая позиция важнее предполагаемой очередности действий.\nИгроки описывают пустые выемки, силуэты, несколько занятых мест или одну оставшуюся форму. По одному количеству в демо нельзя узнать, какой предмет отсутствует.\nВ живой игре пять свежих показаний позволяют выбрать карточку единственного отсутствующего предмета. Когда заняты все пять мест, дальнейший ориентир — крышка и содержимое стола.",
    "observations": [
      {
        "clues": [
          "четыре из пяти",
          "4 из 5",
          "одно место осталось",
          "пуст последн мест",
          "vier von fünf",
          "one slot left",
          "Четыре уже стоят, осталась одна пустая выемка.",
          "Vier stehen schon an ihrem Platz, eine Form ist noch frei.",
          "Four are in place and one outline is still empty."
        ],
        "next": {
          "ru": "Посмотрите на форму последнего свободного места. Где вы видели такое же очертание?",
          "de": "Schaut euch die Form des letzten freien Platzes an. Wo habt ihr diesen Umriss gesehen?",
          "en": "Look at the shape of the last empty space. Where have you seen that outline?"
        }
      },
      {
        "clues": [
          "четыре сто",
          "четыре постав",
          "четыре уже",
          "4 уже",
          "vier stehen",
          "vier schon",
          "four already",
          "four in place"
        ],
        "next": {
          "ru": "Посмотрите на форму последнего свободного места. Где вы видели такое же очертание?",
          "de": "Schaut euch die Form des letzten freien Platzes an. Wo habt ihr diesen Umriss gesehen?",
          "en": "Look at the shape of the last empty space. Where have you seen that outline?"
        },
        "contextOnly": true,
        "ask": {
          "ru": "Вы про четыре предмета на столе или про четыре диска на стене?",
          "de": "Meint ihr vier Gegenstände auf dem Tisch oder die vier Scheiben an der Wand?",
          "en": "Do you mean four objects on the table or the four dials on the wall?"
        },
        "replies": [
          "стол",
          "предмет",
          "артефакт",
          "tisch",
          "gegenständ",
          "table",
          "object"
        ]
      }
    ]
  },
  "lid": {
    "scene": "Подвижная крышка или верхняя плита ритуального стола связана с финалом после размещения пяти предметов. Игроки называют её столешницей, доской или крышкой.\nПоднявшийся верх стола и маленький ящик в его ножке — разные наблюдения. В ножке находится ящик отдельной загадки с зубом.\nВерхний и нижний концевики показывают положение крышки. Оба активных концевика требуют проверки оператором. При отсутствии показаний учитывается только рассказ команды.\nКогда крышка поднялась, нужно осмотреть открывшееся пространство. Игрок проверяет находку сам; положение крышки не доказывает, что ключ уже у команды.",
    "observations": [
      {
        "clues": [
          "верх стола подня",
          "крышк стол отъех",
          "плита поехал",
          "столешниц сдвин",
          "столешниц поднял",
          "tischplatte fährt",
          "tischplatte bewegt",
          "tischplatte oben",
          "top table lifted",
          "top table rose",
          "deckel tisch hoch",
          "tabletop lifted",
          "table lid moved",
          "У стола верхняя плита поехала вверх.",
          "Die ganze Tischplatte ist nach oben gefahren.",
          "The whole top of the table has lifted up."
        ],
        "next": {
          "ru": "Посмотрите, что стало доступно внутри.",
          "de": "Schaut nach, was jetzt darin zugänglich ist.",
          "en": "Look at what you can reach inside now."
        }
      }
    ]
  }
}
$scenes$::jsonb AS data)
UPDATE krampus_radio_book b SET cards=(
  SELECT jsonb_agg(CASE WHEN data ? (card->>'id')
    THEN pg_temp.krampus_add_scene(card,data->(card->>'id')) ELSE card END ORDER BY pos)
  FROM jsonb_array_elements(b.cards) WITH ORDINALITY AS c(card,pos)
), revision=b.revision+1
FROM additions,games g JOIN rooms r ON r.id=g.room_id
WHERE b.game_id=g.id AND lower(r.name)='krampus house'
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(b.cards) c WHERE data ? (c->>'id'));
