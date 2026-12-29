#!/bin/bash
# Isolated target only. Never contacts the source server.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
action=${1:-help}
fail() { printf '%s\n' "$*" >&2; exit 1; }
key() { openssl rand -hex 32; }
stack() { docker compose --env-file .env.server -p quest-migration -f compose.yaml --profile tools --profile live "$@"; }
live() {
  args=()
  if grep -q '^QC_DOMAIN=.' .env.server; then args+=(--profile tls); fi
  if grep -q '^VOICE=yes$' .env.server; then args+=(--profile voice); fi
  docker compose --env-file .env.server -p quest-migration -f compose.yaml --profile live ${args[@]+"${args[@]}"} "$@"
}
case "$action" in
  prepare|maintenance|activate|resume|status|copy|check) ;;
  *) echo "Usage: $0 prepare [https://domain] | activate | status | maintenance | resume | copy FILE.qcb | check"; exit 2 ;;
esac
if command -v flock >/dev/null; then exec 9>.env.lock; flock -n 9 || fail 'Уже идёт операция.'; fi
if [[ ! -f .env.server ]]; then
  [[ "$action" == prepare ]] || fail 'Сначала выполните prepare.'
  url=${2:-http://127.0.0.1:18080}
  [[ "$url" == http://127.0.0.1:18080 || "$url" =~ ^https://[a-zA-Z0-9.-]+$ ]] || fail "Укажите https://домен без пути."
  if docker volume inspect quest-migration_pg >/dev/null 2>&1; then
    fail 'Уже есть том с данными. Восстановите исходный .env.server.'
  fi
  cat > .env.server.new <<EOF
ADMIN_PASSWORD=$(key)
DB_PASSWORD=$(key)
REDIS_PASSWORD=$(key)
ACCESS_KEY=$(key)
REFRESH_KEY=$(key)
RESTORE_KEY=$(key)
DAILY_PASSWORD=$(key)
PUBLIC_URL=$url
QC_DOMAIN=
VOICE=no
EOF
  mv .env.server.new .env.server
fi
[[ -e .env.overrides ]] || touch .env.overrides
stack config -q
case "$action" in
  check) live config -q; exit ;;
  status) stack --profile tls --profile voice ps -a; exit ;;
  copy)
    file=${2:-}
    [[ "$file" =~ ^(before-[0-9a-f-]{36}|daily-[0-9-]{10})\.qcb$ && ! -e "$file" ]] || fail 'Нужно имя копии без пути. Локальный файл не должен существовать.'
    stack run --rm -T --no-deps restore cat "/app/archives/$file" > "$file.partial"
    mv "$file.partial" "$file"; exit ;;
  prepare|maintenance)
    if [[ -n "$(stack ps -q api)" ]]; then
      [[ "$action" == maintenance ]] || fail 'Сайт уже работает. Используйте maintenance только вне игр.'
      stack exec -T api node src/backup/recovery.js idle </dev/null
      read -rp "Остановить этот экземпляр QuestControl для восстановления? Введите STOP: " reply
      [[ "$reply" == STOP ]] || exit 1
      stack --profile tls --profile voice stop https nginx web api document-runner go2rtc krampus-writer krampus-speech
    fi
    if [[ -n "$(stack ps -q restore)" ]]; then
      fail 'Мастер уже запущен. Код хранится в infra/migration/.env.setup. Для отмены используйте resume.'
    fi
    live build
    live pull --ignore-buildable --policy missing
    stack build migrate
    stack up -d --wait postgres redis
    stack run --rm -T migrate
    SETUP_CODE=$(openssl rand -hex 24)
    export SETUP_CODE
    printf '%s\n' "$SETUP_CODE" > .env.setup
    stack up -d --no-build restore
    curl -fsS --retry 15 --retry-all-errors --retry-delay 1 http://127.0.0.1:17890/ >/dev/null
    printf 'Мастер готов. На своём компьютере откройте туннель к целевому серверу:\n'
    printf 'ssh -N -L 17890:127.0.0.1:17890 user@server\nhttp://127.0.0.1:17890/\nКод: %s\n' "$SETUP_CODE"
    echo 'После проверки и импорта выполните ./infra/migration/quest.sh activate.'
    ;;
  activate|resume)
    if [[ "$action" == activate && -n "$(stack ps -q restore)" ]]; then
      printf 'header = "X-Setup-Code: %s"\n' "$(cat .env.setup)" |
        curl -q --config - -fsS http://127.0.0.1:17890/ready >/dev/null || fail "Сначала завершите импорт в мастере."
    fi
    if [[ "$action" == resume && -n "$(stack ps -q restore)" ]]; then
      read -rp "Закрыть мастер и запустить последнее сохранённое состояние? Введите RESUME: " reply
      [[ "$reply" == RESUME ]] || exit 1
    fi
    read -rp "Старый сайт остановлен, можно запускать интеграции? Введите START: " reply
    [[ "$reply" == START ]] || exit 1
    stack stop -t 3 restore
    stack rm -f restore
    rm -f .env.setup
    stack run --rm -T restore node src/backup/recovery.js materialize
    live up -d --wait --wait-timeout 180
    curl -fsS --retry 10 --retry-all-errors http://127.0.0.1:18080/api/health/ready
    echo
    echo 'Проверьте вход владельца. Сохраните .env.server и пароль ежедневных копий DAILY_PASSWORD отдельно от сервера.'
    ;;
esac
