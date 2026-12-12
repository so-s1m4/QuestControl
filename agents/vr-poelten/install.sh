#!/bin/sh
# Stage only. Never starts or restarts services.
set -eu
cd "$(dirname "$0")"
test "$(id -u)" -eq 0
id quest-vr >/dev/null 2>&1 || useradd --system --user-group --home-dir /nonexistent --shell /usr/sbin/nologin quest-vr
install -d -m 750 -o root -g quest-vr /etc/quest-vr /opt/quest-vr
install -m 644 bridge.py /opt/quest-vr/
install -m 644 quest-vr.service /etc/systemd/system/
if ! test -e /etc/quest-vr/identity; then
    ssh-keygen -q -t ed25519 -N '' -C quest-vr -f /etc/quest-vr/identity
    chown quest-vr:quest-vr /etc/quest-vr/identity
fi
for name in known_hosts stations destination; do
    test -e "/etc/quest-vr/$name" || install -m 640 -g quest-vr /dev/null "/etc/quest-vr/$name"
done
cat /etc/quest-vr/identity.pub
