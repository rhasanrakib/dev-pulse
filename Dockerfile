# syntax=docker/dockerfile:1

# Node LTS. Node 25+ no longer bundles Corepack, so pnpm is installed with npm.
ARG NODE_IMAGE=node:26-alpine
ARG PNPM_VERSION=10.34.10

# ---- base: Node + pnpm -------------------------------------------------------
FROM ${NODE_IMAGE} AS base
ARG PNPM_VERSION
RUN npm install -g pnpm@${PNPM_VERSION} && npm cache clean --force
WORKDIR /app

# ---- deps: full dependency tree (build + test) --------------------------------
# Only the manifest and lockfile are copied, so this layer (the slow download)
# is rebuilt only when dependencies change, not on every code change.
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# ---- build: compile TypeScript to dist/ (CommonJS) ----------------------------
FROM deps AS build
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY scripts ./scripts
COPY src ./src
RUN pnpm build

# ---- prod-deps: runtime dependencies only -------------------------------------
# Reinstalled offline from the pnpm store that `deps` already filled, so
# nothing is downloaded twice. Then files Node never loads at runtime are
# removed: source maps, TypeScript sources and types, docs, and native
# binaries for other operating systems.
FROM deps AS prod-deps
RUN rm -rf node_modules \
 && pnpm install --frozen-lockfile --prod --offline \
 && find node_modules/.pnpm -type f \( \
      -name '*.map' -o -name '*.ts' -o -name '*.cts' -o -name '*.mts' \
      -o -iname '*.md' -o -iname '*.markdown' \) -delete \
 && find node_modules/.pnpm -type d -path '*/prebuilds/*' \
      \( -name 'darwin-*' -o -name 'win32-*' -o -name 'freebsd-*' -o -name 'android-*' \) \
      -prune -exec rm -rf {} +

# ---- node-trim / node-slim: the Node image without npm, Yarn or Corepack ------------------
# The app only needs the `node` binary. Deleting files in a later layer would
# not shrink the image, so the trimmed filesystem is copied into a fresh
# single-layer base (cached until NODE_IMAGE changes).
FROM ${NODE_IMAGE} AS node-trim
RUN rm -rf /usr/local/lib/node_modules /usr/local/include /opt/yarn* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg \
      /root/.npm /tmp/*

FROM scratch AS node-slim
COPY --from=node-trim / /
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

# ---- runtime: minimal non-root image ------------------------------------------
FROM node-slim AS runtime
# Container port; compose passes DOCKER_PORT from .env as a build arg.
ARG DOCKER_PORT=3000
ENV NODE_ENV=production \
    PORT=${DOCKER_PORT}
WORKDIR /app

# Owned by root and read-only to the `node` user, so the running app cannot
# rewrite its own code. Ordered from least to most often changed.
COPY package.json ./
COPY --from=prod-deps /app/node_modules ./node_modules
# EJS views and static assets are read from ./src at runtime
COPY src/public ./src/public
COPY src/views ./src/views
COPY --from=build /app/dist ./dist

USER node
EXPOSE ${DOCKER_PORT}

# BusyBox wget is far lighter than starting a second Node process every 15s.
# A 503 (MongoDB or Redis down) makes wget exit non-zero.
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-3000}/api/health" || exit 1

CMD ["node", "dist/main.js"]
