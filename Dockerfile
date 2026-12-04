# Melon in Docker. Start it with `docker compose up -d` (see README.md), which also keeps your data.
FROM node:22-slim

WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/app/data MELON_DOCKER=1

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY . .
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node

EXPOSE 3000
# /healthz only answers requests from inside the container, so this check never exposes anything.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

CMD ["node", "index.js"]
