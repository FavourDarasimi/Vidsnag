FROM node:20-bookworm-slim AS build

WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build:backend
RUN npm prune --omit=dev

FROM node:20-bookworm-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    ffmpeg \
    curl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
    && chmod a+rx /usr/local/bin/yt-dlp \
    && mkdir -p /tmp/vidsnag-downloads \
    && chown -R node:node /tmp/vidsnag-downloads

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV DOWNLOAD_DIR=/tmp/vidsnag-downloads
ENV FILE_RETENTION_HOURS=3
ENV R2_RETENTION_HOURS=3
ENV MAX_CONCURRENT=1
ENV RATE_LIMIT_PER_MINUTE=60

COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist/server ./dist/server

USER node
EXPOSE 3000
CMD ["node", "dist/server/index.js"]
