FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN mkdir -p public
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV A2A_BRIDGE_DATA_DIR=/data
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
RUN addgroup -S hub && adduser -S hub -G hub
COPY --from=builder /app/public ./public
COPY --from=builder --chown=hub:hub /app/.next/standalone ./
COPY --from=builder --chown=hub:hub /app/.next/static ./.next/static
RUN mkdir -p /data && chown hub:hub /data
USER hub
EXPOSE 3000
VOLUME /data
CMD ["node", "server.js"]
