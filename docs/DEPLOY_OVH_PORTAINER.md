# Деплой на OVH через GitHub Actions и Portainer

Схема деплоя:

1. GitHub Actions проверяет API, web и room-agent.
2. После push в `main` собираются Docker-образы API, web, PostgreSQL и gateway.
3. Образы публикуются в GitHub Container Registry (GHCR).
4. GitHub Actions вызывает закрытый webhook Portainer.
5. Portainer загружает свежие образы с тегом `latest` и пересоздаёт Stack.

## 1. Создание Stack

В Portainer откройте **Stacks → Add stack → Repository**:

- Repository URL: URL приватного GitHub-репозитория QuestControl.
- Repository authentication: включить и добавить GitHub Personal Access Token
  только с правом чтения этого репозитория.
- Compose path: `docker-compose.portainer.yml`.
- Automatic updates: включить **Webhook** и сохранить выданный URL.

Для приватных образов добавьте в Portainer Registry `ghcr.io`. Используйте GitHub
логин и token с правом `read:packages`, затем выберите этот Registry для Stack.

## 2. Переменные Stack

Добавьте в Portainer переменные:

```text
REGISTRY_IMAGE_PREFIX=ghcr.io/<github-owner-в-нижнем-регистре>
IMAGE_TAG=latest
HTTP_PORT=10080
HTTPS_PORT=10443
POSTGRES_DB=quest_control
POSTGRES_USER=quest
POSTGRES_PASSWORD=<случайный-секрет>
REDIS_PASSWORD=<другой-случайный-секрет>
JWT_ACCESS_SECRET=<минимум-64-случайных-символа>
JWT_REFRESH_SECRET=<другие-64-случайных-символа>
PSEUDONYMIZATION_SECRET=<отдельный-случайный-секрет>
PUBLIC_URL=https://<домен>
CORS_ORIGIN=https://<домен>
TUYA_BASE_URL=https://openapi.tuyaeu.com
TUYA_MESSAGE_URL=wss://mqe.tuyaeu.com:8285/
TUYA_CLIENT_ID=<tuya-client-id>
TUYA_CLIENT_SECRET=<tuya-client-secret>
BOOTSTRAP_ADMIN_EMAIL=<email-владельца>
BOOTSTRAP_ADMIN_PASSWORD=<одноразовый-сложный-пароль>
TELEGRAM_BOT_TOKEN=<новый токен от BotFather>
TELEGRAM_BOT_USERNAME=<имя бота без @>
```

Секреты должны находиться только в Portainer. Не добавляйте их в GitHub или
репозиторий без необходимости.

Порты `HTTP_PORT` и `HTTPS_PORT` публикуются только на `127.0.0.1`. Внешний
доступ должен идти через основной reverse proxy сервера по `80/443`.
Stack подключает gateway к существующей внешней Docker-сети `proxy`. В Nginx
Proxy Manager используйте hostname `quest-control` и port `80`.

## 3. GitHub Secret

В **Repository → Settings → Secrets and variables → Actions** добавьте:

- `PORTAINER_WEBHOOK_URL` — закрытый webhook конкретного Stack.

Затем создайте repository variable:

```text
DEPLOY_ENABLED=true
```

До появления этой переменной образы будут собираться, но production deploy будет
пропускаться.

## 4. Первый запуск

Сначала вручную запустите Stack в Portainer. После успешного старта выполните
workflow **Build and deploy → Run workflow** и проверьте:

```bash
curl -fsS https://<домен>/api/health/ready
```

После первого входа смените bootstrap-пароль и удалите
`BOOTSTRAP_ADMIN_PASSWORD` из Stack, если приложение больше не использует его.

Сервис `migrate` применяет новые SQL-файлы в отдельных транзакциях и сохраняет
их имена в `schema_migrations`. При первом обновлении старого Stack сервис
распознаёт базу с полной схемой до миграции 041 и регистрирует её историю, чтобы
сохранить текущие настройки и данные при обновлении.

## Подключение AI Router

AI Router разворачивается отдельным стеком. Обновите его образы backend и frontend,
а также образ runner, на котором будет выполняться обработка QuestControl. При
обновлении runner используйте его существующий том с подключением Codex. В
интерфейсе AI Router проверьте, что нужные runner онлайн. Для создания требований
выберите доступный идентификатор **5.6 Luna** или другой подходящей лёгкой модели.
Для проверки фотографий отдельно выберите модель с поддержкой изображений и
уровня **Medium**, например **6.2**, если она доступна.

Создайте в постоянном томе Portainer каталог `/data/questcontrol-inference`.
Ограничьте доступ к каталогу правами `0700`, а к конфигурационным файлам
правами `0600`. В `/data/questcontrol-inference/router.env` задайте параметры
сервиса AI Router:

```text
QUESTCONTROL_SERVICE_TOKEN=<случайный секрет длиной от 32 символов>
QUESTCONTROL_ACCOUNT_USER=<имя пользователя AI Router, которому принадлежит подключение Codex>
QUESTCONTROL_ACCOUNT_ID=<UUID подключения Codex>
QUESTCONTROL_MODEL=<основная модель проверки фото>
QUESTCONTROL_CREATION_MODEL=<основная модель извлечения и создания требований>
QUESTCONTROL_CREATION_ACCOUNT_ID=<необязательно, UUID отдельного подключения для создания>
QUESTCONTROL_CREATION_MODELS=<необязательно, альтернативы для создания через запятую>
QUESTCONTROL_PHOTO_MODELS=<необязательно, альтернативы для фото через запятую>
QUESTCONTROL_CREATION_REASONING=<необязательно, поддерживаемый уровень рассуждения модели создания>
```

UUID подключения и идентификатор модели можно сверить в ответе `GET /api/accounts`
под этим пользователем в AI Router. Используйте данные нужного подключения
с провайдером `codex`. Если для создания указано отдельное подключение, оно должно
принадлежать тому же пользователю. Для фото Router передаёт `medium`. Модели и
альтернативы выбираются в QuestControl в разделе **Аудиты → Настройки ИИ**.
Администратор может сбросить выбор к настройке стека. Путь к файлу можно изменить
переменной стека `QUESTCONTROL_SERVICE_ENV_FILE`.

В `/data/questcontrol-inference/questcontrol.env` задайте параметры QuestControl:

```text
QUESTCONTROL_AI_ROUTER_URL=http://nginx:8081
QUESTCONTROL_AI_ROUTER_TOKEN=<тот же секрет, что в QUESTCONTROL_SERVICE_TOKEN>
```

Путь к этому файлу можно изменить переменной стека `QUESTCONTROL_AI_ROUTER_ENV_FILE`.
Если оба стека на одном сервере используют сеть `proxy`, шлюз QuestControl на
внутреннем порту `8081` направляет только запросы каталога моделей и обработки
в контейнер `ai-router-web`. Порт доступен внутри Docker и не публикуется на хосте.
Если AI Router находится на другом сервере, укажите его HTTPS URL и разрешите в reverse proxy запросы к
`/api/service/questcontrol/infer` размером до 9 МБ с тайм-аутом ожидания ответа
не менее 140 секунд. После изменения файлов пересоздайте контейнеры backend и API.

После обновления AI Router и runner проверьте маршрут из сети QuestControl
на тестовом тексте. Подставьте URL и токен через переменные окружения:

```bash
curl --fail-with-body --max-time 150 \
  -H "Authorization: Bearer ${QUESTCONTROL_AI_ROUTER_TOKEN}" \
  -H "Content-Type: application/json" \
  --data '{"operation":"draftRequirement","prompt":"Return only JSON with the key requirement. Describe a monthly sound equipment check."}' \
  "${QUESTCONTROL_AI_ROUTER_URL%/}/api/service/questcontrol/infer"
```

Ожидается HTTP 200 и JSON с объектом `result`. Затем обновите стек QuestControl
и проверьте на тестовой локации загрузку документа, черновик требования и оценку
тестового фото. В журнале задания QuestControl проверьте, что документ обработан,
а по фото сохранены вердикт и объяснение. После этой проверки включайте реальные
расписания аудита и инвентаризации.

## Переход со стека с видеоаналитикой

Перед обновлением сохраните резервную копию PostgreSQL и при необходимости копии
томов старой видеоаналитики. Миграция `044-remove-camera-ai.sql` удаляет данные и
настройки анализа камер. Откат на старый образ потребует восстановления базы.

После запуска нового стека проверьте список камер, воспроизведение потока, ручное
управление PTZ и сохранённые пресеты. После приёмки в Portainer можно удалить
оставшиеся контейнеры `ai-service`, `vlm`, `vlm-init` и неиспользуемые тома этого
стека `ai_data`, `ai_dataset`, `ai_models`, `ollama_data`. Убедитесь, что выбраны
тома именно QuestControl и они больше не нужны.
