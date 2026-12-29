FROM node:26-alpine AS builder

WORKDIR /app

RUN npm install -g pnpm@12.31.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/

RUN pnpm install --frozen-lockfile

COPY packages/shared packages/shared
COPY apps/server apps/server
COPY apps/web apps/web

RUN pnpm build

RUN pnpm --filter @watch-together/server deploy --prod --legacy /prod/server \
  && rm -rf /prod/server/dist \
  && cp -r /app/apps/server/dist /prod/server/dist \
  && if [ -d /prod/server/node_modules/@watch-together/shared ]; then \
       rm -rf /prod/server/node_modules/@watch-together/shared/dist \
       && cp -r /app/packages/shared/dist /prod/server/node_modules/@watch-together/shared/dist; \
     fi

FROM node:26-alpine AS runtime

WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    SQLITE_PATH=/data/watch-together.sqlite \
    WEB_DIST_DIR=/app/web-dist

RUN mkdir -p /data && chown -R node:node /data /app

COPY --from=builder --chown=node:node /prod/server /app
COPY --from=builder --chown=node:node /app/apps/web/dist /app/web-dist

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"

CMD ["node", "dist/index.js"]
