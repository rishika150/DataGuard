FROM node:22-alpine AS base
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY packages/contracts/package.json packages/contracts/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

FROM base AS build
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY scripts scripts
COPY packages packages
COPY apps apps
RUN npm run build

FROM base AS deps
RUN npm ci --omit=dev --workspace @dataguard/api --no-audit --no-fund

FROM node:22-alpine
# The app starts with node alone. The bundled package managers are unused and carry their own dependencies.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production WEB_DIST=/app/apps/web/dist MIGRATIONS_DIR=/app/db/migrations
WORKDIR /app
COPY --from=deps /app ./
COPY --from=build /app/packages/contracts/dist packages/contracts/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/web/dist apps/web/dist
COPY db/migrations db/migrations
USER node
EXPOSE 8080
CMD ["node", "apps/api/dist/main.js"]
