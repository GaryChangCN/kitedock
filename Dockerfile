# The only runtime dependency is pure JavaScript. No native build or QEMU needed.
FROM --platform=$BUILDPLATFORM node:24-alpine AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-fund --no-audit

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json auth.js relay.js ./
COPY public/ ./public/
USER node
EXPOSE 8080
CMD ["node","relay.js"]
