# Multi-stage standalone build for Coolify (Build Pack: Dockerfile).
#
# Why a Dockerfile: the Nixpacks build wrote every Coolify build-time variable into the
# generated Dockerfile as ARG and ENV, so all eight of this app's variables were recorded in
# the shipped image. Turning off "Inject Build Args to Dockerfile" did not help, because
# Nixpacks writes them itself. Only a Dockerfile we control keeps them out.
#
# SECRETS - THE ARG RULE. Exactly two ARGs may ever appear in this file:
#
#   DATABASE_URL                 migrate deploy runs in the build and needs a reachable database
#   COOLIFY_BUILD_SECRETS_HASH   Coolify's hash of all build-time variables, keyed with its
#                                APP_KEY, so not itself a secret
#
# Coolify passes `--build-arg KEY` for every build-time variable it holds, secrets included.
# An ARG declared here with a matching name receives the real value and records it in the
# image history. So a third ARG is a leak, whatever it is named. "Inject Build Args to
# Dockerfile" must also stay OFF: it inserts an ARG for every build-time variable after every
# FROM, which defeats this rule entirely.
#
# Migrations run in the build, not at container start. A failed migration therefore fails
# `docker build`, Coolify marks the deploy failed, and the previous container keeps serving.
# Nothing half-migrated ever goes live, and because the build runs first, a compile error
# cannot migrate the database either.
#
# The build reaches the database only because Coolify builds with `--network host` plus a
# generated `--add-host <container>:<ip>` for every container on its network. The per-app
# setting `include_network_hosts_in_build` must stay ON, and this app must not move to a
# dedicated build server, or `migrate deploy` can no longer resolve DATABASE_URL's host.
#
# Base images are Debian slim, not Alpine: Prisma's engines want glibc and OpenSSL.

FROM oven/bun:1.2.22-slim AS base
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app

# Dependencies: only the files that decide them, so this layer survives every source change.
# prisma.config.ts is required, not optional - the Prisma CLI loads it for the migrations
# path and the datasource URL, and without it migrate deploy falls back to defaults silently.
# Its loadEnvFile calls are already wrapped in try/catch, so the missing .env files are fine.
FROM base AS deps
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY package.json bun.lock prisma.config.ts ./
COPY prisma/schema.prisma ./prisma/schema.prisma
RUN bun install --frozen-lockfile

# Build: runs next build, THEN migrates, both inside build:deploy.
#
# That order matters. With migrations first, a next build failure left production migrated
# with no image to deploy - old code against a new schema, the state this design exists to
# prevent. Building first means a build failure cannot touch the database. next build does
# not read the database (verified: it completes against an unreachable DATABASE_URL), so
# nothing is lost by deferring the migration.
FROM deps AS build
ARG DATABASE_URL
# Part of the cache key of the RUN below, so changing any Coolify variable and redeploying
# re-runs the migrations instead of serving the whole step from the layer cache. Declared
# after the deps stage so the install layer stays cached.
ARG COOLIFY_BUILD_SECRETS_HASH
# src/env.ts validates the auth and email secrets at import time and next build imports it.
# The build image holds none of them, by design. Set here only: the runtime stage below must
# never carry this, or a container missing AUTH_SECRET would boot instead of failing loudly.
ENV SKIP_ENV_VALIDATION=1
# src/app/layout.tsx picks the production domain for metadataBase off NODE_ENV. next build
# defaults it internally, but relying on that default would mean the committed domain is
# chosen by something this file does not state.
ENV NODE_ENV=production
COPY . .
RUN bun run build:deploy

# Runtime: the standalone server and nothing else. No Bun, no Prisma CLI, no migrations.
#
# curl and wget ARE required, despite nothing here using Coolify Scheduled Tasks. Coolify
# injects its HTTP health check into the container as
#   ["CMD-SHELL","curl -s -X 'GET' -f '<path>' > /dev/null || wget -q -O- '<path>' ... || exit 1"]
# and adds those two packages automatically only for Nixpacks builds, not Dockerfile builds.
# node:24-bookworm-slim installs curl and wget to fetch Node and then purges them. Without
# them every deploy fails its health check AFTER migrations have already run against
# production - a migrated database with un-migrated code live, which is the exact state this
# whole design exists to prevent.
FROM node:24-bookworm-slim AS runtime
RUN apt-get update \
  && apt-get install -y --no-install-recommends curl wget \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
WORKDIR /app
RUN groupadd -g 1001 nodejs \
  && useradd -u 1001 -g nodejs -M nextjs
COPY --from=build --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=build --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=build --chown=nextjs:nodejs /app/public ./public
RUN mkdir -p .next/cache && chown nextjs:nodejs .next/cache
USER nextjs
EXPOSE 3000
CMD ["node", "server.js"]
