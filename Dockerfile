# Same version as `packageManager` in package.json (CI reads it from there).
FROM oven/bun:1.4.2 AS bun

FROM node:24.16.0-bookworm-slim AS dependencies
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
# bun only installs; Node runs install scripts, the build and the server.
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY package.json bun.lock bunfig.toml ./
COPY patches ./patches
# The root postinstall records the installed lockfile for check:deps.
COPY scripts/check-installed-dependencies.mjs ./scripts/
RUN --mount=type=cache,id=finance-tracker-bun,target=/root/.bun/install/cache bun install --frozen-lockfile

FROM dependencies AS development
RUN mkdir -p data .astro node_modules/.vite node_modules/.vite-temp node_modules/.astro && chown node:node /app data .astro node_modules/.vite node_modules/.vite-temp node_modules/.astro
USER node
ENV NODE_ENV=development SQLITE_PATH=/app/data/finance.sqlite ASTRO_DEV_BACKGROUND=0
EXPOSE 4321
CMD ["sh", "-c", "node scripts/local-init.mjs && exec node node_modules/astro/bin/astro.mjs dev --host 0.0.0.0 --port 4321"]

FROM dependencies AS production-dependencies
RUN --mount=type=cache,id=finance-tracker-bun,target=/root/.bun/install/cache rm -rf node_modules && bun install --frozen-lockfile --production

FROM dependencies AS build
COPY astro.config.ts tsconfig.json sentry.client.config.js sentry.client.deferred.js ./
# astro.config.ts imports these; without them the config does not load.
COPY scripts/lib/astro-build-files.ts scripts/lib/vite-hoist-transitive-imports.ts ./scripts/lib/
COPY server ./server
COPY src ./src
COPY public ./public
RUN bun run build

FROM node:24.16.0-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4321 SQLITE_PATH=/app/data/finance.sqlite
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/dist ./dist
COPY server ./server
COPY migrations ./migrations
COPY scripts/local-init.mjs ./scripts/local-init.mjs
RUN mkdir data && chown node:node data
USER node
EXPOSE 4321
# server/node.mjs wraps the Astro standalone server: precompressed assets and compressed HTML/JSON.
CMD ["sh", "-c", "node scripts/local-init.mjs && exec node server/node.mjs"]
