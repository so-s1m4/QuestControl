#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
[[ $EUID -eq 0 ]] || { echo 'Требуется sudo.'; exit 1; }
grep -aq 'Raspberry Pi' /proc/device-tree/model
ip -4 route show 192.168.31.0/24 | grep -Eq '^192\.168\.31\.0/24 dev '
systemctl is-active --quiet quest-room-agent
test -s qc-krampus.conf
if [[ -f /etc/wireguard/qc-krampus.conf ]] && ! cmp -s qc-krampus.conf /etc/wireguard/qc-krampus.conf; then
  echo 'На этой Raspberry Pi уже есть другая конфигурация qc-krampus. Установка остановлена.'
  exit 1
fi
if ! command -v wg-quick >/dev/null || ! command -v iptables >/dev/null; then
  apt-get update
  DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get install -y --no-install-recommends wireguard-tools iptables
fi
install -d -m 700 /etc/wireguard
install -m 600 qc-krampus.conf /etc/wireguard/qc-krampus.conf
install -m 755 pi-forward.sh /usr/local/sbin/qc-krampus-forward
systemctl enable --now wg-quick@qc-krampus
for attempt in {1..15}; do
  if ping -I qc-krampus -c 1 -W 2 10.214.31.1 >/dev/null; then
    echo 'Канал с сервером WireGuard работает.'
    exit 0
  fi
  sleep 1
done
echo 'Служба установлена, но сервер пока не отвечает. Проверьте исходящий UDP 51820 и sudo wg show qc-krampus.'
exit 1
