#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
trap 'echo "Установка не завершена. Проверьте подключение к Wi-Fi Крампуса и доступ по SSH."; read -r -p "Нажмите Enter для выхода." ignored || true' ERR
test -s qc-krampus.conf
# Authenticate against the Mac's previously trusted krampus.local host key,
# including when the venue Wi-Fi does not support multicast DNS.
dest=escapers@krampus.local
opts=(-o StrictHostKeyChecking=yes -o HostKeyAlias=krampus.local -o ConnectTimeout=8)
if ! ssh "${opts[@]}" "$dest" 'test -r /proc/device-tree/model && grep -aq "Raspberry Pi" /proc/device-tree/model && systemctl is-active --quiet quest-room-agent'; then
  opts+=(-o HostName=192.168.31.131)
  ssh "${opts[@]}" "$dest" 'test -r /proc/device-tree/model && grep -aq "Raspberry Pi" /proc/device-tree/model && systemctl is-active --quiet quest-room-agent'
fi
tmp=$(ssh "${opts[@]}" "$dest" 'umask 077; mktemp -d /tmp/qc-vpn.XXXXXXXX')
[[ "$tmp" =~ ^/tmp/qc-vpn\.[A-Za-z0-9]{8}$ ]] || exit 1
cleanup(){
  ssh "${opts[@]}" "$dest" "rm -f '$tmp/qc-krampus.conf' '$tmp/pi-forward.sh' '$tmp/install-pi.sh'; rmdir '$tmp'" || true
}
trap cleanup EXIT
COPYFILE_DISABLE=1 tar -cf - qc-krampus.conf pi-forward.sh install-pi.sh | ssh "${opts[@]}" "$dest" "umask 077; tar -xf - -C '$tmp'"
ssh -t "${opts[@]}" "$dest" "sudo /bin/bash '$tmp/install-pi.sh'"
cleanup
trap - EXIT ERR
echo 'Готово. Для проверки с другой сети включите профиль WireGuard и откройте нужный адрес в сети 192.168.31.0/24.'
read -r -p 'Нажмите Enter для выхода.' ignored || true
