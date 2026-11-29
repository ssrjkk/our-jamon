FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:24-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# Адрес витрины нужен именно на сборке: Next снимает robots и prerender-страницы сейчас,
# и без SHOP_URL в образ ложится адрес демо — живая витрина начинает указывать каноник
# на GitHub Pages. ENV здесь же даёт verify-build сверить собранные адреса с боевым.
ARG SHOP_URL
ENV SHOP_URL=$SHOP_URL
RUN npm run build && node scripts/verify-build.mjs

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
ENV ORDERS_DB_PATH=/app/data/orders.sqlite
RUN mkdir -p /app/data && chown node:node /app/data
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
COPY --from=builder --chown=node:node /app/public ./public
COPY --from=builder --chown=node:node /app/scripts/backup-orders.mjs ./scripts/backup-orders.mjs
COPY --from=builder --chown=node:node /app/scripts/verify-orders-backup.mjs ./scripts/verify-orders-backup.mjs
USER node
VOLUME ["/app/data"]
EXPOSE 3000
# Готовность проверяет сам оркестратор: контейнер с упавшей базой или не поднявшимся
# сервером не должен притворяться живым перед reverse-proxy и мониторингом.
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "server.js"]
