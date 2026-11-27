# KnackAgentry API and worker images (built by CDK during deploy: targets "api" and "worker")
FROM node:24-alpine AS base
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/ui/package.json packages/ui/
COPY infra/package.json infra/

FROM base AS build
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/api apps/api
COPY apps/worker apps/worker
RUN npm run build -w @kh/api && npm run build -w @kh/worker

# Production dependencies of the API and worker only
FROM base AS proddeps
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund -w @kh/api -w @kh/worker

FROM node:24-alpine AS api
WORKDIR /app
ENV NODE_ENV=production
COPY --from=proddeps /app/node_modules ./node_modules
COPY --from=build /app/apps/api/dist ./dist
COPY apps/api/migrations ./migrations
COPY apps/api/seeds ./seeds
USER node
EXPOSE 3000
# Migrations and library seed are idempotent and serialized with advisory locks
CMD ["sh", "-c", "node dist/migrate.mjs && node dist/seed.mjs && exec node dist/index.mjs"]

FROM node:24-alpine AS worker
WORKDIR /app
ENV NODE_ENV=production
COPY --from=proddeps /app/node_modules ./node_modules
COPY --from=build /app/apps/worker/dist ./dist
USER node
CMD ["node", "dist/index.mjs"]
