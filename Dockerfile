# Runtime dependencies are pure JavaScript. No native build or QEMU needed.
FROM --platform=$BUILDPLATFORM node:24-alpine AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN mkdir -p /data/kitedock && touch /data/kitedock/.keep && npm ci --omit=dev --ignore-scripts --no-fund --no-audit

FROM node:24-alpine
ENV NODE_ENV=production KITEDOCK_DB=/data/kitedock/devices.sqlite
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=dependencies --chown=1000:1000 /data /data
COPY package.json LICENSE invite.js relay.js ./
COPY src/relay/ ./src/relay/
COPY src/shared/ ./src/shared/
COPY public/ ./public/
USER node
EXPOSE 8080
CMD ["node","relay.js"]
