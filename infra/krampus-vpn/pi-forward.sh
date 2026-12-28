#!/bin/bash
set -euo pipefail
dev=qc-krampus
lan=192.168.31.0/24
nic=$(ip -4 route show "$lan" | awk 'NR==1 && $2=="dev" {print $3}')
[[ "$nic" =~ ^[a-zA-Z0-9_-]+$ && "$nic" != "$dev" ]] || { echo "No direct LAN route for $lan"; exit 1; }
state=/run/qc-krampus-forward
clients=10.214.31.0/29
rule(){
  local table=$1 chain=$2
  shift 2
  if [[ "$action" == up ]]; then
    iptables -w -t "$table" -C "$chain" "$@" 2>/dev/null || iptables -w -t "$table" -I "$chain" 1 "$@"
  else
    iptables -w -t "$table" -D "$chain" "$@" 2>/dev/null || true
  fi
}
action=${1:?up or down}
[[ "$action" == up || "$action" == down ]] || exit 2
# Only VPN clients can initiate connections. Do not route their Internet traffic.
rule filter FORWARD -i "$dev" -j DROP
rule filter FORWARD -o "$dev" -j DROP
rule filter FORWARD -i "$dev" -o "$nic" -s "$clients" -d "$lan" -j ACCEPT
rule filter FORWARD -i "$nic" -o "$dev" -s "$lan" -d "$clients" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
rule nat POSTROUTING -o "$nic" -s "$clients" -d "$lan" -j MASQUERADE
rule filter INPUT -i "$dev" -s "$clients" -j ACCEPT
if [[ "$action" == up ]]; then
  [[ -f "$state" ]] || cat "/proc/sys/net/ipv4/conf/$nic/forwarding" > "$state"
  echo 1 > "/proc/sys/net/ipv4/conf/$nic/forwarding"
  echo 1 > "/proc/sys/net/ipv4/conf/$dev/forwarding"
elif [[ -f "$state" ]]; then
  cat "$state" > "/proc/sys/net/ipv4/conf/$nic/forwarding"
  rm -f "$state"
fi
