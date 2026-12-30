FROM node:26-alpine AS builder

WORKDIR /app

ARG NODE_EXTRA_CA_CERTS
RUN --mount=type=secret,id=npm_ca npm install -g pnpm@12.31.0

RUN --mount=type=bind,target=/src \
    --mount=type=secret,id=npm_ca \
    --mount=type=cache,id=watch-together-pnpm,target=/pnpm/store \
    cp /src/package.json /src/pnpm-lock.yaml /src/pnpm-workspace.yaml /src/tsconfig.base.json ./ \
  && cp -R /src/apps /src/packages ./ \
  && pnpm install --store-dir=/pnpm/store --frozen-lockfile \
  && pnpm build \
  && pnpm --filter @watch-together/server deploy --store-dir=/pnpm/store --prod --legacy /prod/server \
  && cp -r /app/apps/web/dist /prod/server/web-dist \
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

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"

CMD ["node", "dist/index.js"]
