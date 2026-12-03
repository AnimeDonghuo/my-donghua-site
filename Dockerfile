FROM node:20-alpine AS base

FROM base AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install

FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV UV_THREADPOOL_SIZE=2
# Cap V8 heap + semi-space for Koyeb Free Tier (512MB RAM / 0.1 vCPU) so GC runs early
# without OOM-killing the container or thrashing CPU at 100%!
ENV NODE_OPTIONS="--max-old-space-size=320 --max-semi-space-size=8"
ENV PORT=3000

COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static

EXPOSE 3000
CMD ["node", "server.js"]
