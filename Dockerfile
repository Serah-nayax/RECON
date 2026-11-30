# RECON image for the Kubernetes dev cluster, served under https://dev.tigapo.com/recon
#
# Build:  docker build -t recon .
# Run:    docker run --env-file <file> -p 8080:8080 recon
# The database URL, access key and AI key are NOT in the image: they come from the cluster's
# secrets (see the env list in the README / deployment notes).

ARG NODE_IMAGE=node:24-bookworm-slim
ARG PNPM_VERSION=12.16.1
# Dashboard base path, must match RECON_BASE_PATH at runtime (with a trailing slash here)
ARG BASE_PATH=/recon/

# ---------- build: install, build the dashboard and the API ----------
FROM ${NODE_IMAGE} AS build
ARG PNPM_VERSION
ARG BASE_PATH
RUN npm install -g pnpm@${PNPM_VERSION}
WORKDIR /src

# Dependency manifests first, so the install layer is cached when only code changes
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY api-server/package.json api-server/
COPY dashboard/package.json dashboard/
COPY lib/db/package.json lib/db/
RUN pnpm install --frozen-lockfile

COPY . .
# The dashboard build reads PORT (required by its config, not used by the build itself)
RUN PORT=5000 BASE_PATH=${BASE_PATH} pnpm --filter @workspace/dashboard run build
RUN pnpm --filter @workspace/api-server run build
# Production-only node_modules for the API (the bundle keeps Crawlee, Playwright, etc. external)
RUN pnpm --filter @workspace/api-server --prod deploy /out/api-server

# ---------- runtime ----------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    PORT=8080 \
    RECON_BASE_PATH=/recon \
    DASHBOARD_DIST=/app/dashboard/dist/public \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    RECON_MODELS_DIR=/app/models \
    RECON_DB_CACHE=off
WORKDIR /app/api-server

COPY --from=build /out/api-server ./
COPY --from=build /src/api-server/dist ./dist
COPY --from=build /src/api-server/data ./data
COPY --from=build /src/dashboard/dist/public /app/dashboard/dist/public

# Chromium for the Google Maps search (Playwright), with the system libraries it needs.
# procps gives "ps": Crawlee reads the memory used with it on Linux, and the slim image has none
# (Sydney FEC failed at 548/809 cells with "spawn ps ENOENT", Nov 26, 2026).
RUN ./node_modules/.bin/playwright install --with-deps chromium \
    && apt-get install -y --no-install-recommends procps \
    && rm -rf /var/lib/apt/lists/*

# Writable folders for the scoring model cache and the local row cache; the app runs as "node"
RUN mkdir -p /app/models /app/api-server/.db-cache \
    && chown -R node:node /app

USER node
EXPOSE 8080
CMD ["node", "--max-old-space-size=2048", "--enable-source-maps", "./dist/index.mjs"]
