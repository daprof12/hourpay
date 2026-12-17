# Hourpay API. Build from the repository root:  docker build -f apps/api/Dockerfile -t hourpay-api .
# Runs TypeScript directly with tsx (as in dev). Migrations run at start-up. ffmpeg renders social videos.
FROM node:26-alpine
# fontconfig + a fallback font so card text renders; the brand fonts are read from apps/api/assets/fonts when present.
RUN apk add --no-cache ffmpeg tini fontconfig font-dejavu
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci -w @hourpay/api && npm cache clean --force
COPY apps/api apps/api
COPY apps/web/public apps/web/public
WORKDIR /app/apps/api
ENV FONTCONFIG_FILE=/app/apps/api/assets/fonts/fonts.conf NODE_ENV=production PORT=4000 SOCIAL_MEDIA_DIR=/data/social MEDIA_DIR=/data/media FFMPEG_PATH=ffmpeg
RUN mkdir -p /data/social /data/media && chown -R node:node /data
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s CMD wget -qO- http://127.0.0.1:4000/healthz || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "scripts/with-fonts.mjs", "src/server.ts"]
