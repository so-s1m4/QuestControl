#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
base=/opt/krampus-power
apt-get install -y uhubctl python3-requests python3-cryptography git
install -d "$base" 
if [[ ! -d "$base/lumisync/.git" ]]; then git clone -q https://github.com/Minlor/LumiSync.git "$base/lumisync"; fi
git -C "$base/lumisync" checkout --quiet --detach d3ad9d2791aac56404bdcfc2d1093172171ed8a3
install -m 755 usb-power "$base/"
install -m 644 power.py "$base/"
install -m 644 krampus-usb@.service /etc/systemd/system/
install -m 644 60-krampus-power.rules /etc/polkit-1/rules.d/
install -d -o quest-agent -g quest-agent -m 700 /var/lib/quest-control-agent/krampus-power
systemctl daemon-reload
