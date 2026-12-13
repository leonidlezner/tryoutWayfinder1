FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# The nightly backup job: the same app plus restic and rclone. Built only when asked for (target: backup).
FROM node:24-slim AS backup
ENV NODE_ENV=production DATA_DIR=/data BACKUP_STAGING=/backup/staging
RUN apt-get update && apt-get install -y --no-install-recommends restic rclone ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY deploy/backup.sh deploy/backup-loop.sh ./deploy/
RUN mkdir -p /backup/staging /data && chown -R node:node /backup /data
VOLUME /backup
USER node
CMD ["/app/deploy/backup-loop.sh"]

FROM node:24-slim
ENV NODE_ENV=production DATA_DIR=/data PORT=3000 HOST=0.0.0.0
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
RUN mkdir /data && chown node:node /data
VOLUME /data
EXPOSE 3000
USER node
CMD ["node", "dist/server.js"]

