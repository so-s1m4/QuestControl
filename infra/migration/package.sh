#!/bin/bash
# Export only versioned installation files. No working tree, credentials or dumps.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
rev=$(git rev-parse --verify "HEAD^{commit}")
mkdir -p output/migration
name="QuestControl-Server-${rev:0:12}"
file="output/migration/$name.tar.gz"
git archive --format=tar.gz --prefix="$name/" -o "$file.partial" "$rev" -- \
  apps/api apps/web apps/document-runner apps/krampus-writer apps/krampus-speech \
  agents/room-agent agents/camera-webrtc agents/vr-poelten agents/krampus-power \
  infra/postgres infra/nginx infra/migration infra/krampus-vpn infra/systemd infra/sshd \
  docs/BACKUPS.md docs/RASPBERRY_PI.md docs/CAMERAS.md
mv "$file.partial" "$file"
echo "$file"
