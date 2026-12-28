#!/bin/bash
# Install from /opt/qc-camera-rtc during a maintenance window.
set -euo pipefail
cd /opt/qc-camera-rtc
: "${QC_LOCATION_ID:?Set the QuestControl location UUID}"
: "${PUBLIC_IP:?Set the server IPv4 address}"
ha=homeassistant-homeassistant-1
root=$(docker volume inspect homeassistant_config --format '{{.Mountpoint}}')
test "$root" = /var/lib/docker/volumes/homeassistant_config/_data
test -x ./relay
docker compose config -q
test -s cameras.txt
umask 077
docker exec -i -e QC_LOCATION_ID="$QC_LOCATION_ID" quest-preview-api-1 node --input-type=module < provision.mjs > relay.sha256.tmp
grep -Eq '^[0-9a-f]{64}$' relay.sha256.tmp
chmod 444 relay.sha256.tmp
mv relay.sha256.tmp relay.sha256
install -d -m 750 -g 65532 "$root/questcontrol_stream"
python3 - "$root" <<'PY'
import json,sys,pathlib
root=pathlib.Path(sys.argv[1])
ids=set(pathlib.Path("cameras.txt").read_text().split())
dest=root/"questcontrol_stream/approved.json"
rows=json.loads((root/".storage/core.entity_registry").read_text())["data"]["entities"]
approved={r["entity_id"]:r["id"] for r in rows if r["entity_id"] in ids and r["entity_id"].startswith("camera.") and r["platform"]=="tuya"}
assert ids and set(approved)==ids, "Verify approved Tuya cameras"
if dest.exists():
    assert json.loads(dest.read_text())==approved, "Review registry changes before reauthorizing devices"
else:
    dest.write_text(json.dumps(approved))
PY
stamp=$(date -u +%Y%m%dT%H%M%SZ)
cp -p "$root/configuration.yaml" "./configuration.$stamp.bak"
install -d -m 755 "$root/custom_components/questcontrol_stream"
install -m 644 custom_components/questcontrol_stream/{__init__.py,manifest.json} "$root/custom_components/questcontrol_stream/"
if ! grep -q '^questcontrol_stream:' "$root/configuration.yaml"; then
  printf '\nquestcontrol_stream:\n' >> "$root/configuration.yaml"
fi
if ! docker exec "$ha" python -m homeassistant --script check_config -c /config; then
  cp -p "./configuration.$stamp.bak" "$root/configuration.yaml"; exit 1
fi
docker restart -t 45 "$ha"
for n in $(seq 1 60); do
  if curl -sf --max-time 3 --unix-socket "$root/questcontrol_stream/bridge.sock" http://ha/cameras -o /dev/null; then
    printf 'PUBLIC_IP=%s\n' "$PUBLIC_IP" > .env
    docker compose up -d --force-recreate
    exit 0
  fi
  sleep 2
done
cp -p "./configuration.$stamp.bak" "$root/configuration.yaml"
docker restart -t 45 "$ha"
exit 1
