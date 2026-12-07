# syntax=docker/dockerfile:1
FROM node:24.23.0-bookworm-slim AS base
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/* && npm install -g pnpm@10.28.2

FROM base AS dependencies
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
RUN pnpm install --frozen-lockfile

FROM dependencies AS api-build
COPY packages/contracts packages/contracts
COPY apps/api apps/api
RUN pnpm --filter @nurseryflow/contracts build && pnpm --filter @nurseryflow/api build
RUN pnpm --filter @nurseryflow/api deploy --prod --legacy /opt/runtime

FROM base AS api
COPY --from=api-build /opt/runtime /app/apps/api
RUN mkdir -p /var/lib/nurseryflow/attachments && chown node:node /var/lib/nurseryflow/attachments
USER node
WORKDIR /app/apps/api
ENV BIND_ADDRESS=0.0.0.0 PORT=3100
CMD ["node","dist/main.js"]

FROM dependencies AS web-build
COPY packages/contracts packages/contracts
COPY apps/web apps/web
RUN pnpm --filter @nurseryflow/contracts build && pnpm --filter @nurseryflow/web build
FROM nginx:stable-alpine AS web
COPY deploy/proxy/app.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /app/apps/web/dist /usr/share/nginx/html
