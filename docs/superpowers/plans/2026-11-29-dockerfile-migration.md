# bibletracker2026 Dockerfile Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move bibletracker2026 from the Nixpacks build pack to a multi-stage standalone Dockerfile that runs Prisma migrations inside the build, so no application secret reaches the shipped image and a failed migration stops the deploy.

**Architecture:** Three stages. `deps` installs with Bun from the lockfile; `build` declares exactly two `ARG`s and runs `prisma migrate deploy && next build`; `runtime` is `node:24-bookworm-slim` carrying only `.next/standalone`, `.next/static` and `public`. Coolify's build pack switches to Dockerfile by hand before the PR merges.

**Tech Stack:** Next.js 16.2.12, React 19.2.3, Prisma 7.3 with `@prisma/adapter-pg`, Bun 1.2.22, PostgreSQL 17, Docker/BuildKit, Coolify 4.7.10.

**Spec:** `docs/superpowers/specs/2026-11-29-dockerfile-migration-design.md`

## Global Constraints

- Exactly two `ARG`s in the Dockerfile, ever: `DATABASE_URL` and `COOLIFY_BUILD_SECRETS_HASH`. Both declared in the `build` stage, after `deps`.
- Build base `oven/bun:1.2.22-slim`; runtime base `node:24-bookworm-slim`. Debian slim, not Alpine.
- Bun pinned to `1.2.22`, matching `.github/workflows/ci.yml`. Do not raise it to the local 1.3.5 in this change.
- App listens on port 3000. Health check path `/api/health`.
- `SKIP_ENV_VALIDATION=1` is set in the `build` stage only, never in `runtime`.
- `curl` and `wget` ARE installed in the runtime stage. **This corrects the original plan**,
  which said they were unnecessary because nothing uses Coolify Scheduled Tasks: Coolify
  injects its health check as `["CMD-SHELL","curl ... || wget ... || exit 1"]` and adds those
  packages only for Nixpacks builds. Removing them makes every deploy fail its health check
  after migrations have already run. See the spec's dated correction.
- **This repo has no test runner.** There is no Vitest/Jest/Bun-test setup and this change does not add one. "Write the failing test" is therefore replaced throughout by an executable check - `bun run lint`, `bun run typecheck`, a real `docker build`, or a probe against a running container - stated as a command plus the output that means it passed. Each task still runs its check before the implementation and after it.
- Commits follow Conventional Commits. Work on `feature/dockerfile-build`, branched from `main`. Never commit to `main`.
- Never add stderr redirection to a command, and never pipe build, install or migration output into `head`, `tail` or `grep`.

## Review Focus

1. **A container started without `AUTH_SECRET` must still fail loudly on boot.** `SKIP_ENV_VALIDATION` leaking into the runtime stage would turn a missing secret into a silent half-working app. Pinned in Task 2, Step 9.
2. **A failed migration must fail the build.** The whole fail-fast guarantee rests on `migrate deploy` running in a `RUN` whose non-zero exit aborts `docker build`. Pinned in Task 2, Step 11.
3. **No secret name may appear in the shipped image.** Goal 1 is only met if `docker history` and `Config.Env` are clean of the seven non-`DATABASE_URL` names. Pinned in Task 2, Step 10.
4. **`metadataBase` must resolve to the production domain in a production build**, not the `http://localhost:3000` fallback, now that `AUTH_URL` no longer reaches the build. Pinned in Task 1, Step 7.
5. **A redeploy with no commit change must still run migrations.** If `COOLIFY_BUILD_SECRETS_HASH` is not in the cache key of the `build:deploy` layer, a cached layer silently skips migrations while the deploy reports success. Pinned in Task 2, Step 12.

---

### Task 1: Make the app buildable without secrets

**Files:**
- Modify: `next.config.ts`
- Modify: `src/env.ts`
- Modify: `src/app/layout.tsx:32`
- Modify: `package.json` (scripts block)
- Delete: `scripts/db-migrate-safe.sh`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: a `bun run build` that completes with only `DATABASE_URL` and `SKIP_ENV_VALIDATION=1` in the environment, and emits `.next/standalone/server.js`. Task 2 depends on both facts. Also produces `bun run build:deploy`, the single command the Dockerfile's `build` stage runs.

- [ ] **Step 1: Branch**

```bash
git checkout -b feature/dockerfile-build
```

- [ ] **Step 2: Verify the build fails today without the auth secrets**

Run: `env -u AUTH_SECRET -u AUTH_GOOGLE_ID -u AUTH_GOOGLE_SECRET -u RESEND_API_KEY bun run build`
Expected: FAIL with the `@t3-oss/env-nextjs` invalid-environment-variables error naming `AUTH_SECRET`. This is the condition Step 3 removes; if it passes instead, stop and re-read `src/env.ts` before changing anything.

- [ ] **Step 3: Add the validation escape hatch to `src/env.ts`**

Add `skipValidation: !!process.env.SKIP_ENV_VALIDATION` to the `createEnv({...})` call. Change nothing else: the `server` schema and `runtimeEnv` map stay exactly as they are, so a runtime boot without the escape hatch still validates all five variables.

- [ ] **Step 4: Add `output: "standalone"` to `next.config.ts`**

Add it as a top-level key on the `nextConfig` object. Leave `reactStrictMode`, `turbopack` and `images` untouched.

- [ ] **Step 5: Replace the `metadataBase` source in `src/app/layout.tsx`**

Define a module-level constant in the same file:

```ts
const SITE_URL =
  process.env.AUTH_URL ??
  (process.env.NODE_ENV === "production"
    ? "https://bible.cgdev.site"
    : "http://localhost:3000");
```

and use `new URL(SITE_URL)` for `metadataBase`. `AUTH_URL` stays an override so a preview or a renamed domain still wins when it is set.

- [ ] **Step 6: Rewrite the `package.json` scripts**

- add `"build:deploy": "prisma migrate deploy && next build"`
- change `"start"` to `"next start"`
- remove `"db:migrate:safe"`

Leave `"build"`, `"migrate:deploy"`, `"db:seed"`, `"db:reset-password"`, `"lint"`, `"typecheck"`, `"check"`, `"setup:hooks"` and `"postinstall"` as they are.

- [ ] **Step 7: Verify the secretless build now succeeds and bakes the right domain** (Review Focus 4)

Run: `env -u AUTH_SECRET -u AUTH_GOOGLE_ID -u AUTH_GOOGLE_SECRET -u RESEND_API_KEY SKIP_ENV_VALIDATION=1 NODE_ENV=production bun run build`
Expected: PASS, and `.next/standalone/server.js` exists.

Then run: `grep -rl "bible.cgdev.site" .next/server`
Expected: at least one file in the server build carries the production domain. This app is largely auth-gated, so there may be no prerendered HTML to inspect; a hit in the server bundle is enough. If the only domain in the output is `localhost:3000`, Step 5 is wrong.

- [ ] **Step 8: Delete the dead migration repair script**

```bash
git rm scripts/db-migrate-safe.sh
```

Production evidence is in the spec's Constraints: no row in `_prisma_migrations` has `finished_at` NULL with `rolled_back_at` NULL, so its `UPDATE` has matched nothing since February.

- [ ] **Step 9: Run the project checks**

Run: `bun run check`
Expected: PASS, both lint and typecheck clean.

- [ ] **Step 10: Commit**

```bash
git add next.config.ts src/env.ts src/app/layout.tsx package.json
git commit -m "build(deploy): make the production build run without application secrets"
```

---

### Task 2: The Dockerfile

**Files:**
- Create: `Dockerfile`
- Create: `.dockerignore`
- Modify: `README.md`

**Interfaces:**
- Consumes: `bun run build:deploy` and `output: "standalone"` from Task 1.
- Produces: an image whose entrypoint is `node server.js` on port 3000, built with exactly `--build-arg DATABASE_URL` and `--build-arg COOLIFY_BUILD_SECRETS_HASH`. Task 3's CI job and Task 4's Coolify rollout both build this same file.

- [ ] **Step 1: Start a throwaway Postgres for local verification**

```bash
docker run -d --name btr-verify-db -e POSTGRES_PASSWORD=verify -p 55432:5432 postgres:17-alpine
docker exec btr-verify-db psql -U postgres -c "CREATE DATABASE bibletracker2026;"
```

Every later step in this task uses `postgresql://postgres:verify@host.docker.internal:55432/bibletracker2026` as the build `DATABASE_URL`. This is a local throwaway: it never touches the VPS.

- [ ] **Step 2: Write `.dockerignore` first and verify it excludes the right things**

Entries: `**/node_modules`, `.next`, `.git`, `.gitignore`, `.env`, `.env.*`, `.vscode`, `.idea`, `*.md` with `!README.md`, plus this repo's extras `bible_readings.sql` and `old-db-scriptures.txt`. Do not exclude `prisma/` or the `src` tree the build needs.

- [ ] **Step 3: Write the `Dockerfile`**

Three stages as in the spec. The file opens with a comment block stating the two-ARG rule and why a third would leak: Coolify passes `--build-arg KEY` for every build-time variable it holds, so any matching `ARG` receives the real value and records it in the image history.

- `deps` from `oven/bun:1.2.22-slim`: `WORKDIR /app`, copy `package.json`, `bun.lock`, `prisma/schema.prisma`, `prisma.config.ts`, then `RUN bun install --frozen-lockfile`. `prisma.config.ts` is required, not optional: the Prisma CLI loads it for the migrations path and datasource URL.
- `build` from `deps`: `ARG DATABASE_URL`, `ARG COOLIFY_BUILD_SECRETS_HASH`, `ENV SKIP_ENV_VALIDATION=1`, `COPY . .`, `RUN bun run build:deploy`.
- `runtime` from `node:24-bookworm-slim`: a non-root user, the three `COPY --from=build --chown` lines for `.next/standalone`, `.next/static` and `public`, a writable `.next/cache`, `ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000`, `EXPOSE 3000`, `CMD ["node", "server.js"]`.

Install `openssl` in whichever stages turn out to need it. Determine this by building, not by assuming: Prisma 7 with `@prisma/adapter-pg` may ship no native query engine, in which case `runtime` needs none.

- [ ] **Step 4: Build the image**

Run:
```bash
docker build \
  --build-arg DATABASE_URL=postgresql://postgres:verify@host.docker.internal:55432/bibletracker2026 \
  --build-arg COOLIFY_BUILD_SECRETS_HASH=local-verify-1 \
  -t btr-verify:1 .
```
Expected: PASS, and the output shows `prisma migrate deploy` applying all 12 migrations against the empty throwaway database.

- [ ] **Step 5: Check the image size**

Run: `docker images btr-verify:1`
Expected: well under 1 GB. The spec's estimate is roughly 350 MB, against 1.92 GB on Nixpacks. A result near 1 GB means the runtime stage is carrying the install layer and the `COPY --from=build` lines are wrong.

- [ ] **Step 6: Run the container with a full runtime environment**

```bash
docker run -d --name btr-verify-app -p 3100:3000 \
  -e DATABASE_URL=postgresql://postgres:verify@host.docker.internal:55432/bibletracker2026 \
  -e AUTH_SECRET=verify -e AUTH_GOOGLE_ID=verify -e AUTH_GOOGLE_SECRET=verify \
  -e RESEND_API_KEY=verify -e AUTH_URL=http://localhost:3100 \
  btr-verify:1
```

- [ ] **Step 7: Probe the health endpoint**

Run: `curl -fsS http://localhost:3100/api/health`
Expected: `{"status":"ok"}`. This is the same path Coolify's health check uses.

- [ ] **Step 8: Confirm the standalone server is what is running**

Run: `docker exec btr-verify-app sh -c 'ls /app; which bun || echo NO-BUN'`
Expected: `server.js` present, and `NO-BUN` - the runtime image must not carry Bun, the Prisma CLI or the migrations folder.

- [ ] **Step 9: Confirm a missing secret still fails the boot** (Review Focus 1)

Run:
```bash
docker run --rm -e DATABASE_URL=postgresql://postgres:verify@host.docker.internal:55432/bibletracker2026 btr-verify:1
```
Expected: the container exits non-zero with the `@t3-oss/env-nextjs` error naming the missing variables. A container that starts and serves means `SKIP_ENV_VALIDATION` leaked into the runtime stage.

Then run: `docker image inspect btr-verify:1 --format '{{json .Config.Env}}'`
Expected: no `SKIP_ENV_VALIDATION` entry.

- [ ] **Step 10: Confirm no secret name is in the image** (Review Focus 3)

Run:
```bash
docker history --no-trunc btr-verify:1 > /tmp/btr-history.txt
for k in AUTH_SECRET AUTH_GOOGLE_ID AUTH_GOOGLE_SECRET RESEND_API_KEY AUTH_URL NODE_ENV NIXPACKS_NODE_VERSION; do
  printf '%s: ' "$k"; grep -c "$k" /tmp/btr-history.txt
done
```
Expected: `0` for every name except `NODE_ENV`, which is a legitimate `ENV` line in the runtime stage. `DATABASE_URL` will appear in the build stage's history and is the one accepted exception.

- [ ] **Step 11: Confirm a failed migration fails the build** (Review Focus 2)

Run the Step 4 build again with `--no-cache` and a `DATABASE_URL` whose port is closed, for example `...@host.docker.internal:55499/...`.
Expected: `docker build` exits non-zero at the `bun run build:deploy` layer and produces no `btr-verify` image. If the build succeeds, migrations are not actually gating it and the chosen approach is not in place.

- [ ] **Step 12: Confirm the secrets hash busts the build cache** (Review Focus 5)

Run the Step 4 build twice more without `--no-cache`: once with `COOLIFY_BUILD_SECRETS_HASH=local-verify-1`, then with `COOLIFY_BUILD_SECRETS_HASH=local-verify-2`.
Expected: the first is served `CACHED` at the `build:deploy` layer; the second re-runs it, shown by `prisma migrate deploy` appearing again in the output. If the second is also cached, the `ARG` is not in that layer's cache key and a Coolify variable change would silently skip migrations.

- [ ] **Step 13: Add the two deploy notes to `README.md`**

One short section covering: Coolify's per-application `include_network_hosts_in_build` must stay on, since the build resolves the database only through Coolify's generated `--add-host` entries and turning it off (or moving to a dedicated build server) breaks `migrate deploy`; and rolling back to an older image after a schema change runs old code against the migrated database, so a rollback needs a matching database restore.

- [ ] **Step 14: Tear down the local verification containers**

```bash
docker rm -f btr-verify-app btr-verify-db
docker rmi -f btr-verify:1
```

- [ ] **Step 15: Commit**

```bash
git add Dockerfile .dockerignore README.md
git commit -m "build(deploy): build production from a multi-stage Dockerfile"
```

---

### Task 3: CI image build

**Files:**
- Create: `.github/workflows/docker-build.yml` (**corrects the original plan**, which said
  to add a job to `ci.yml`: GitHub applies `paths` filters per workflow, not per job, so a
  path-filtered job there would need a third-party action)

**Interfaces:**
- Consumes: the `Dockerfile` and `.dockerignore` from Task 2.
- Produces: nothing other tasks depend on.

The spec leaves it to the builder whether this lands here or as a follow-up. It is the only automated guard on the two-ARG rule and on the migrations, so it belongs here unless it proves awkward; if it does, drop the task and say so rather than half-doing it.

- [ ] **Step 1: Verify the current workflow is green on the branch**

Run: `gh run list --branch feature/dockerfile-build --limit 3`
Expected: the existing `lint-and-typecheck` job passing. Push first if no run exists.

- [ ] **Step 2: Add a `docker-build` job**

In its own `docker-build.yml`, a job that runs only when `Dockerfile`, `.dockerignore`, `package.json`, `bun.lock`, `prisma/**` or `next.config.ts` change. It uses a `postgres:17-alpine` service container, creates the `bibletracker2026` database, and builds with both build args, the `DATABASE_URL` pointing at the service. Do not add it to branch protection: it is not a required check.

- [ ] **Step 3: Commit and push**

```bash
git add .github/workflows/ci.yml
git commit -m "ci(docker): build the Dockerfile against Postgres"
git push -u origin feature/dockerfile-build
```

- [ ] **Step 4: Verify the job runs and passes**

Run: `gh run watch`
Expected: `docker-build` succeeds, and its log shows `prisma migrate deploy` applying 12 migrations.

---

### Task 4: Coolify rollout and production verification

**Files:** none. This task is configuration and verification on the VPS.

**Interfaces:**
- Consumes: a merged `main` containing the Dockerfile.
- Produces: the running production container, and the evidence that Goal 1 is met.

**Every step here is outward-facing and touches production. Confirm with the user before each numbered group below, even though the spec approves them: approval of a design is not approval of a particular moment to apply it.**

- [ ] **Step 1: Open the PR and let CI finish**

```bash
gh pr create --fill
gh pr checks --watch
```

- [ ] **Step 2: Switch Coolify before merging**

Order matters and is the spec's call. With auto-deploy on push enabled, merging first would trigger one Nixpacks build of a commit whose `start` no longer migrates. In Coolify, for application `s80gggswk8k08kocgoc8swsk`:

1. Build pack: Nixpacks to Dockerfile.
2. Confirm "Inject Build Args to Dockerfile" is still off.
3. Un-flag as build-time, production and preview: `AUTH_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, `RESEND_API_KEY`, `NODE_ENV`, `AUTH_URL`. They stay runtime variables.
4. Turn preview deployments off.
5. Delete `NIXPACKS_NODE_VERSION` from production and preview.

- [ ] **Step 3: Verify the configuration landed before merging**

Run, over SSH to `vps`, a query against `coolify-db` for this application's `build_pack`, `is_preview_deployments_enabled` and the `is_buildtime` flags on its environment variables.
Expected: `dockerfile`, `f`, and `is_buildtime` true only for `DATABASE_URL`.

- [ ] **Step 4: Merge, and watch the deploy**

Merge the PR. The webhook triggers a Dockerfile build.
Expected: the deployment reaches "Rolling update completed" with the health check passing on `/api/health`.

- [ ] **Step 5: Verify the production image, names and counts only**

Against the new image: count the eight variable names in `docker history` and in `Config.Env`, and list `/app` for env files. Expected: only `DATABASE_URL`, and only in history; `NODE_ENV` as a legitimate runtime `ENV`; no env file in `/app`. **Print counts and names, never values** - this is the mistake that exposed `AUTH_GOOGLE_SECRET` on 2026-11-29.

- [ ] **Step 6: Confirm the image shrank**

Expected: roughly 350 MB against the previous 1.92 GB.

- [ ] **Step 7: Delete the old tainted image**

By full ID, only after confirming no container uses it. No bulk prune: an untagged image on that host is the production Postgres.

- [ ] **Step 8: Report**

Image size before and after, the name counts, the disk figure, and container health. Then the open follow-ups from the spec: a separate preview database before previews go back on, rotating `AUTH_GOOGLE_SECRET`, and moving access-group-staff.
