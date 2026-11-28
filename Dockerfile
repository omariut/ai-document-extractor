# One multi-stage Dockerfile for every image. Build with --build-arg APP=<package>
# and --target node-runtime | migrate | web.

FROM node:24-alpine AS base
RUN corepack enable

# 1. Prune the monorepo down to the target package and its workspace deps.
FROM base AS pruner
ARG APP
WORKDIR /repo
COPY . .
RUN pnpm dlx turbo@2 prune ${APP} --docker

# 2. Install from the lockfile (cached unless manifests change), then build.
FROM base AS builder
ARG APP
WORKDIR /repo
COPY --from=pruner /repo/out/json/ .
RUN pnpm install --frozen-lockfile
COPY --from=pruner /repo/out/full/ .
RUN pnpm turbo run build --filter=${APP}...

# 3a. Node runtime for api and worker: production deps only, non-root.
FROM builder AS deployer
ARG APP
RUN pnpm --filter=${APP} deploy --prod /prod

FROM node:24-alpine AS node-runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deployer /prod .
# A fresh named volume copies this dir's owner, so the non-root user can write PDFs.
RUN mkdir -p /data/pdfs && chown node:node /data/pdfs
USER node
CMD ["node", "dist/main.js"]

# 3b. Migrations need the Prisma CLI (a dev dependency), so run from the builder.
#     turbo prune keeps only workspace packages, so the seed's fixtures are copied
#     from the build context.
FROM builder AS migrate
COPY fixtures /repo/fixtures
RUN mkdir -p /data/pdfs && chown node:node /data/pdfs
WORKDIR /repo/packages/db
CMD ["sh", "-c", "pnpm prisma migrate deploy && node dist/seed.js"]

# 3c. Web: static Vite build served by nginx, which also proxies /api.
FROM nginx:1.29-alpine AS web
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /repo/apps/web/dist /usr/share/nginx/html
