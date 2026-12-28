#!/bin/sh
# Only Docker-published WebRTC media to the dedicated bridge.
set -eu
for protocol in udp tcp; do
  set -- -i eth0 -o br-qc-rtc -p "$protocol" --dport 8556 -m conntrack --ctstate DNAT --ctorigdstport 8556 -j ACCEPT
  iptables -w -C DOCKER-USER "$@" 2>/dev/null || iptables -w -I DOCKER-USER 1 "$@"
done
