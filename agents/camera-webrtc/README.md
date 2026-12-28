# QuestControl WebRTC

The Home Assistant adapter accepts requests on a local Unix socket. It resolves approved Tuya registry IDs to single-use camera sources on demand. The relay has a read-only mount of the socket directory. It does not mount the Home Assistant configuration or Docker socket. Its internal HTTP port 9081 is not published. Only WebRTC media is exposed on TCP and UDP port 8556.

A viewer submits an audio and video recvonly SDP offer through the QuestControl API. The relay strips client candidates and responds as an ICE-lite peer. The client must be able to reach the advertised IPv4 address. A single FFmpeg process per camera sends H.264 and Opus over loopback to Pion. Both tracks must deliver packets before the API returns an answer. The relay closes the connection if either track stalls. The last disconnect stops the encoder. No media is recorded. Do not log stream URLs, SDP, authorization headers or FFmpeg arguments.

## Maintenance on Contabo

Use a maintenance window. Installation restarts only Home Assistant and the media relay. Keep the existing Home Assistant stack and its named volume. The relay is a separate Compose project connected to the existing isolated QuestControl network. If the Home Assistant image tag is changed, check for libx264 and libopus support and test the camera adapter against that version.

1. Run `go test -race ./...` on a machine with FFmpeg. Build with `CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -o relay .`.
2. Copy the executable, `custom_components`, `compose.yaml`, `provision.mjs`, and `install.sh` to a root-only directory `/opt/qc-camera-rtc`. Put explicitly approved camera entity IDs in `cameras.txt`, one per line. All entries must belong to the same site.
3. Set `QC_LOCATION_ID` to that site's UUID and `PUBLIC_IP` to the server's public IPv4 address. Run `./install.sh`. Provisioning stores an internal relay credential using the existing encrypted app settings and leaves only its digest in the relay. It never issues external keys. The adapter pins the approved registry IDs on first install. New devices require deliberate approval. Keep the socket directory group 65532.
4. Verify the camera list and preview from the owner's external API panel. Check both tracks. Never include a live key in a test fixture or screenshot.
5. For a relay-only update, atomically replace the executable and run `docker compose up -d --force-recreate` from the directory. For rollback, stop the relay, remove the questcontrol_stream entry from Home Assistant's configuration, validate and restart Home Assistant. The installer saves a timestamped backup of the YAML. Restore the entire backup only if no subsequent settings have changed.
