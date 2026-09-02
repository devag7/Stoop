# syntax=docker/dockerfile:1.7
#
# SprintWire — the single application container.
#
# Everything the product does at runtime lives in this one image: the Next.js
# web app, the tRPC router, the WebSocket gateway, the BullMQ workers and the
# Hocuspocus document server, all in one Node process. That is the whole point
# of the four-container contract (docs/PROJECT.md §13).
#
# Build (from the repository root):
#   docker build -t sprintwire:local .
#
# Build the dev image only:
#   docker build --target dev -t sprintwire:dev .
#
# Stages:
#   base      Node 22 + pnpm via corepack
#   pruner    `turbo prune` — isolates the app's slice of the monorepo so a
#             change to an unrelated package does not invalidate the cache
#   builder   install + build the pruned workspace, then strip devDependencies
#   dev       toolchain only; source arrives via bind mount (compose dev file)
#   runner    minimal, non-root, tini as PID 1

# -----------------------------------------------------------------------------
# base
# -----------------------------------------------------------------------------
FROM node:22-alpine AS base

ENV PNPM_HOME=/pnpm
# Both entries are needed: pnpm resolves its global bin directory to
# $PNPM_HOME/bin and refuses to install a global package unless that exact
# path is on PATH.
ENV PATH="/pnpm:/pnpm/bin:${PATH}"
# libc6-compat: some native npm packages ship glibc-linked prebuilt binaries.
RUN apk add --no-cache libc6-compat tini \
    && mkdir -p /pnpm \
    && corepack enable

WORKDIR /app

# -----------------------------------------------------------------------------
# pruner — cut the monorepo down to just what `app` needs
# -----------------------------------------------------------------------------
FROM base AS pruner

RUN pnpm add -g turbo@^2

COPY . .

# Produces:
#   out/json/  manifests + lockfile only  -> the cacheable dependency layer
#   out/full/  the actual source          -> the layer that changes constantly
RUN turbo prune @sprintwire/server @sprintwire/web --docker

# -----------------------------------------------------------------------------
# builder — install, build, then drop devDependencies
# -----------------------------------------------------------------------------
FROM base AS builder

# Manifests first. This layer is reused across every source-only change.
COPY --from=pruner /app/out/json/ ./

# `turbo prune` does not carry root tsconfig files into its output, and every
# package extends tsconfig.base.json. Without it tsc silently loses `target`
# and `lib` and the build dies claiming Set and Promise do not exist — an error
# that points nowhere near the actual cause.
COPY --from=pruner /app/tsconfig.base.json ./

RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile

COPY --from=pruner /app/out/full/ ./

ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production

RUN pnpm exec turbo run build \
      --filter=@sprintwire/server... \
      --filter=@sprintwire/web...

# Re-resolve node_modules with production dependencies only. Everything is
# already compiled at this point, so build tooling is dead weight from here on.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --prod --frozen-lockfile --ignore-scripts \
    && pnpm store prune || true

# -----------------------------------------------------------------------------
# dev — used only by infra/docker-compose.dev.yml
# Source and node_modules are supplied by volumes; this stage is just the
# toolchain. Dependencies are installed on container start so the container's
# node_modules always match the container's platform, never the host's.
# -----------------------------------------------------------------------------
FROM base AS dev

RUN apk add --no-cache git
ENV NODE_ENV=development
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
EXPOSE 3000 9229
ENTRYPOINT ["/sbin/tini", "--", "sh", "-c", "pnpm install --frozen-lockfile && exec \"$0\" \"$@\""]
CMD ["pnpm", "dev"]

# -----------------------------------------------------------------------------
# runner — what actually ships
# -----------------------------------------------------------------------------
FROM node:22-alpine AS runner

LABEL org.opencontainers.image.title="SprintWire" \
      org.opencontainers.image.description="Self-hosted work platform — projects, docs, chat, and an AI that calls typed procedures." \
      org.opencontainers.image.source="https://github.com/devag7/sprintwire" \
      org.opencontainers.image.licenses="Apache-2.0"

RUN apk add --no-cache libc6-compat tini

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOST=0.0.0.0 \
    PORT=3000 \
    HTTPS_PORT=8443 \
    NODE_OPTIONS="--enable-source-maps"

# Dedicated unprivileged account. High UID so it cannot collide with a real
# user on a bind-mounted host directory.
RUN addgroup -g 10001 -S sprintwire \
    && adduser -u 10001 -S -G sprintwire -h /app -s /sbin/nologin sprintwire

WORKDIR /app

COPY --from=builder --chown=10001:10001 /app ./
COPY --chown=10001:10001 infra/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod 0755 /usr/local/bin/docker-entrypoint.sh \
    && mkdir -p /app/certs \
    && chown -R 10001:10001 /app/certs

USER sprintwire

EXPOSE 3000 8443

# Node 22 has a global fetch, so the image needs no curl or wget.
#
# Protocol and port are derived from TLS_ENABLED rather than hardcoded: with
# TLS on — the compose default — the app listens on HTTPS 8443 and nothing at
# all answers on 3000, so a fixed http://…:3000 probe marks a perfectly healthy
# container unhealthy forever. The certificate is self-signed by install.sh and
# this connection is the container talking to itself, so verification is
# disabled for the probe only.
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=10 \
  CMD node -e "const t=process.env.TLS_ENABLED==='true';if(t)process.env.NODE_TLS_REJECT_UNAUTHORIZED='0';const p=t?(process.env.HTTPS_PORT||8443):(process.env.PORT||3000);fetch((t?'https':'http')+'://127.0.0.1:'+p+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# tini reaps zombies and forwards SIGTERM, so `docker compose stop` is a clean
# shutdown rather than a 10-second wait followed by SIGKILL.
ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "apps/server/dist/index.js"]
