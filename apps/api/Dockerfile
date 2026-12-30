FROM golang:1.27.5-alpine AS camera
WORKDIR /build
COPY agents/camera-webrtc/go.mod agents/camera-webrtc/go.sum ./
COPY agents/camera-webrtc/cmd/krampus-video ./cmd/krampus-video
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /krampus-video ./cmd/krampus-video
FROM node:22-alpine AS deps
WORKDIR /app
COPY apps/api/package*.json ./
RUN npm install --omit=dev
FROM node:22-alpine
RUN apk add --no-cache curl ffmpeg
WORKDIR /app
COPY --from=camera /krampus-video /usr/local/bin/krampus-video
COPY --from=deps /app/node_modules ./node_modules
COPY apps/api/package*.json ./
COPY apps/api/src ./src
COPY apps/api/templates ./templates
COPY agents/room-agent/package.json agents/room-agent/package-lock.json /tmp/room-agent-release/
COPY agents/room-agent/src /tmp/room-agent-release/src
RUN cd /tmp/room-agent-release && npm ci --omit=dev --ignore-scripts && mkdir -p /app/releases && tar -czf /app/releases/room-agent.tar.gz -C /tmp/room-agent-release . && rm -rf /tmp/room-agent-release
COPY agents/room-agent/package.json /app/releases/room-agent-package.json
RUN mkdir -p /app/archives /app/cameras /app/krampus-video && chown node:node /app/archives /app/cameras /app/krampus-video
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD curl -f http://127.0.0.1:3000/health/live || exit 1
CMD ["node","src/server.js"]
