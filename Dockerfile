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
FROM base AS prod-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod

# ---- test: real-backend E2E runner (docker compose --profile test) -----------
FROM deps AS test
COPY tsconfig.json tsconfig.build.json nest-cli.json jest.config.cjs ./
COPY src ./src
COPY test ./test
COPY examples ./examples
RUN chown -R node:node /app
USER node
ENV NODE_ENV=test
CMD ["pnpm", "test:e2e"]

# ---- runtime: minimal non-root image ------------------------------------------
FROM ${NODE_IMAGE} AS runtime
# Container port; compose passes DOCKER_PORT from .env as a build arg.
ARG DOCKER_PORT=3000
ENV NODE_ENV=production \
    PORT=${DOCKER_PORT}
WORKDIR /app

COPY --chown=node:node package.json ./
COPY --chown=node:node --from=prod-deps /app/node_modules ./node_modules
COPY --chown=node:node --from=build /app/dist ./dist
# EJS views and local Bootstrap assets are read from ./src at runtime
COPY --chown=node:node src/views ./src/views
COPY --chown=node:node src/public ./src/public

USER node
EXPOSE ${DOCKER_PORT}

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/main.js"]
