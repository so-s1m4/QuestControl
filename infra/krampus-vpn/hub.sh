#!/bin/bash
set -euo pipefail
ns=qc-krampus
dev=wg-qck
config=/etc/wireguard/qc-krampus.conf
inside(){ ip netns exec "$ns" "$@"; }
stop_hub(){
  ip netns delete "$ns" 2>/dev/null || true
}
case "${1:-}" in
  down) stop_hub; exit 0 ;;
  up) ;;
  *) exit 2 ;;
esac
test -s "$config"
# Create the UDP socket in the public namespace. Put decrypted IP traffic
# and the venue route in a separate namespace, away from Docker bridges.
ip netns add "$ns"
trap stop_hub ERR
ip link add "$dev" type wireguard
if ! ip link set "$dev" netns "$ns"; then
  ip link del "$dev"
  stop_hub
  exit 1
fi
inside wg setconf "$dev" "$config"
ip -n "$ns" link set lo up
ip -n "$ns" address add 10.214.31.1/24 dev "$dev"
inside sysctl -qw net.ipv4.ip_forward=1
inside nft -f - <<'RULES'
table inet qc_vpn {
  chain input {
    type filter hook input priority filter; policy drop;
    iifname "lo" accept
    ip daddr 10.214.31.1 icmp type echo-request accept
    iifname "wg-qck" ip saddr 10.214.31.2 ip daddr 10.214.31.1 tcp sport 22 ct state established accept
  }
  chain forward {
    type filter hook forward priority filter; policy drop;
    ct state invalid drop
    ip saddr { 10.214.31.3, 10.214.31.4, 10.214.31.5 } ip daddr { 192.168.31.0/24, 10.214.31.2 } accept
    ip saddr { 192.168.31.0/24, 10.214.31.2 } ip daddr { 10.214.31.3, 10.214.31.4, 10.214.31.5 } ct state established,related accept
  }
}
RULES
ip -n "$ns" link set dev "$dev" mtu 1380 up
ip -n "$ns" route add 192.168.31.0/24 dev "$dev"
