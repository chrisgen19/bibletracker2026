# bibletracker2026: Nixpacks to a multi-stage standalone Dockerfile

Date: 2026-11-29
Status: approved design, not yet implemented

## Intent and why

bibletracker2026 deploys on Coolify with the Nixpacks build pack. Nixpacks writes every
Coolify build-time variable into the Dockerfile it generates, as `ARG` and `ENV` lines, so
all eight of this app's variables are recorded in the shipped image: five entries each in
`docker history`, plus `Config.Env`. A redeploy on 2026-11-29 with Coolify's "Inject Build
Args to Dockerfile" turned **off** produced an image with the same eight names still in it,
which confirms the setting cannot fix a Nixpacks build. Only a Dockerfile we control can.

A sister app, budget-tracker, made the same switch (away from Railpack) in PRs #444, #445
and #446. Its write-up is at `~/projects/Dockerfile-Switch-Files-Changed.md`. This design
follows that shape deliberately, so the two apps stay one pattern.

Secondary benefit: the image drops from about 1.92 GB (388 MB of Nix packages plus a
1.09 GB install) to roughly 350 MB. That is worth having but is not the reason to act;
this app deploys rarely and is not filling the disk.

## Goals

1. No application secret appears in the shipped image: not in `docker history`, not in
   `Config.Env`, not in a file under `/app`.
2. A failed migration stops the deploy. The previous container keeps serving and no
   half-migrated application is ever live.
3. The runtime image carries only what serving needs.
4. The same mental model as budget-tracker, so one pattern covers both apps.

## Non-goals

- Rotating `AUTH_GOOGLE_SECRET`, which an earlier session partially exposed in its own
  transcript. That is separate work and should happen regardless of this change.
- Moving access-group-staff to a Dockerfile. Same problem, its own change.
- Introducing a test framework. This repo has none, and this change does not add one.
- Changing the health check. `/api/health` on port 3000 already works and Coolify is
  already configured for it.
- Any change to what the application does.

## Anti-goals

These would make the change a failure even if it technically shipped.

- A deploy that starts a new container when migrations have failed.
- More `ARG` declarations than the two named below. Coolify passes `--build-arg KEY` for
  every build-time variable it has, so any `ARG` whose name matches one of them silently
  receives the real value and records it in the image history. The `ARG` list is the whole
  security boundary of this design.
- "Inject Build Args to Dockerfile" being switched back on. It is off today; it inserts an
  `ARG` for every build-time variable after every `FROM`, which defeats the point.

## Constraints

Found by reading the repo and production, not assumed.

- `src/env.ts:4` validates `DATABASE_URL`, `AUTH_SECRET`, `AUTH_GOOGLE_ID`,
  `AUTH_GOOGLE_SECRET` and `RESEND_API_KEY` at import time via `@t3-oss/env-nextjs`.
  `next build` imports it, so a build stage holding only `DATABASE_URL` fails without an
  escape hatch.
- `next.config.ts` has no `output: "standalone"`. Without it there is no standalone server
  to copy and the runtime stage has no small thing to ship.
- The Prisma 7 generator is `prisma-client` with `output = "../src/generated/prisma"`, and
  `/src/generated/prisma` is gitignored. The client must be generated during the build.
  `postinstall` already runs `prisma generate`, which needs only `prisma/schema.prisma`.
- The lockfile is `bun.lock` (lockfileVersion 1). CI pins Bun 1.2.22; the local machine
  runs 1.3.5.
- All eight Coolify variables are flagged build-time, for both production and preview.
  Preview deployments exist as a configuration and carry their own `DATABASE_URL`.
- Coolify already has `dockerfile_location` set to `/Dockerfile` and the health check on
  `/api/health`. Switching the build pack is a UI change, not a repo change.
- Production `_prisma_migrations`, read 2026-11-29: 12 migrations applied, schema up to
  date. `20260208130627_add_reading_entries` finished cleanly on 2026-02-08.
  `20260211124405_add_show_missed_days` was rolled back at 2026-02-11 12:51:44 and
  re-applied three seconds later. No row is in a failed state. There is also a 14th row,
  `20260211000000_add_show_missed_days`, with no matching directory in the repo;
  `migrate deploy` ignores unrecognised applied rows, so it needs no action.
- **The build can reach Postgres, by container name, but only because of how Coolify builds.**
  Verified on 2026-11-29. The database is the shared container `o0cc0cgwcc0wccc04k880gg4`
  (every app on this host uses it), attached only to the `coolify` bridge network, with no
  published host port. A plain `docker build` cannot reach it: resolving the name fails on
  the default network and on `--network host`, the container IP `10.0.1.20` is unreachable
  from the default build network, and BuildKit refuses `--network coolify` outright.
  Coolify makes it work by always building with `--network host` plus a generated
  `--add-host <container>:<ip>` for every container on the destination network
  (`ApplicationDeploymentJob::networkHostFlags`, Coolify 4.7.10). So the existing
  `DATABASE_URL`, which names the container, resolves during a Coolify build and nowhere
  else. Two consequences, both carried into Risks: the per-application setting
  `include_network_hosts_in_build` must stay on (confirmed `t` for this app and for
  budget-tracker), and the mechanism is disabled when an application builds on a dedicated
  build server.
- `COOLIFY_BUILD_SECRETS_HASH` is genuinely passed as a build argument on this instance,
  confirmed in `ApplicationDeploymentJob.php`, independently of the "Inject Build Args"
  toggle.
- `src/app/layout.tsx:32` reads `process.env.AUTH_URL` at module scope for `metadataBase`.
  Next evaluates that during `next build` for statically rendered routes, so a build stage
  without `AUTH_URL` bakes the `http://localhost:3000` fallback into page metadata.
- Auto-deploy on push and preview deployments are both enabled for this application.

## Approaches

**Dropped: migrations stay at container start** (the current `bun run db:migrate:safe &&
next start`). A failed migration yields a container that exits and restarts while Coolify
has already begun the rolling swap, which is the behaviour we are trying to remove. It also
forces Bun, the Prisma CLI, `prisma/schema.prisma` and `prisma/migrations` into a runtime
image whose purpose is to carry only the standalone server.

**Considered: migrations as a Coolify pre-deployment command.** Zero secret `ARG`s, and
migrations run on the runtime network with the runtime `DATABASE_URL` rather than a build
argument. Rejected on two counts: the runtime image has to keep the Prisma CLI, its engines
and the migrations folder, landing nearer 450 to 500 MB; and whether a failing
pre-deployment command aborts the deploy or merely logs was never verified. The core
requirement would have rested on an unverified mechanism.

**Chosen: migrations in the build stage.** `prisma migrate deploy` runs inside the image
build, immediately after `next build`.

**Correction, 2026-11-29, from the pull request review.** This design originally put the
migration *before* `next build`. A Codex review pointed out that a `next build` failure then
leaves production migrated with no image to deploy - old code against a new schema, this
design's own anti-goal. The order is reversed. `next build` does not read the database
(verified: it completes against an unreachable `DATABASE_URL`), so nothing is lost. **This
applies to budget-tracker too**, which still migrates first. A migration failure fails `docker build`, Coolify
marks the deploy failed, and no new container is created. The mechanism is already proven
on this host by budget-tracker, and the runtime image stays minimal.

Accepted cost: `DATABASE_URL` is recorded in the build stage's history, so one secret
remains in the image instead of eight. A second cost is that rolling back to an older image
runs older code against an already-migrated schema; that is inherent to migrating ahead of
the swap and is called out in Risks.

## The design

### Image

Three stages.

- **deps** - `oven/bun:1.2.22-slim`, pinned to the version CI already uses. Copies
  `package.json`, `bun.lock`, `prisma/schema.prisma` and `prisma.config.ts` only, then
  `bun install --frozen-lockfile`. `prisma.config.ts` is required, not optional: the Prisma
  CLI loads it (production logs "Loaded Prisma config from prisma.config.ts") and it sets
  both the migrations path and the datasource URL. Omitting it makes `migrate deploy` fall
  back to defaults silently. Its `loadEnvFile` calls for `.env.local` and `.env` are already
  wrapped in try/catch, so they are harmless in an image with neither file. Nothing else is copied, so a source change does not invalidate the
  install layer. `postinstall` generates the Prisma client here.
- **build** - from deps. Declares exactly two `ARG`s, then copies the source and runs
  `bun run build:deploy`.
- **runtime** - `node:24-bookworm-slim`. Copies `.next/standalone`, `.next/static` and
  `public` from build, runs as a non-root user, `CMD ["node", "server.js"]`.

Building with Bun and serving with Node is a deliberate split and my call: the lockfile is
Bun's, so the install must be Bun's, while Next's standalone output targets Node and
budget-tracker already serves that way. One pattern across the two apps, and no Bun-on-
standalone surprises.

Base images are Debian slim, not Alpine, matching budget-tracker's reasoning about glibc
and OpenSSL. Whether the runtime stage still needs `openssl` installed is left to the
builder to determine: Prisma 7 with `@prisma/adapter-pg` may ship no native query engine,
in which case only the build stage needs it. Verify rather than assume.

**Correction, 2026-11-29, found during implementation review.** This design originally said
`curl` and `wget` were not needed, since nothing on this app uses Coolify Scheduled Tasks.
That is wrong, and it conflated Scheduled Tasks with the health check. Coolify injects its
HTTP health check into the container as
`["CMD-SHELL","curl ... || wget ... || exit 1"]` - confirmed by inspecting both the running
bibletracker2026 and budget-tracker containers - and adds those packages automatically only
for Nixpacks builds, not Dockerfile builds. `node:24-bookworm-slim` purges both after
installing Node. Without them the build succeeds, the migrations commit against production,
and the new container then fails its health check: a migrated database with un-migrated code
live, which is this design's own anti-goal. The runtime stage installs `curl` and `wget`,
matching budget-tracker. **This correction applies to access-group-staff too**, which the
Follow-ups below schedule for the same treatment.

### The two ARGs, and only these two

```
ARG DATABASE_URL                   # migrate deploy needs a reachable database
ARG COOLIFY_BUILD_SECRETS_HASH     # Coolify's hash of all build variables, keyed with its
                                   # APP_KEY, so not itself a secret
```

`COOLIFY_BUILD_SECRETS_HASH` exists only to sit in the cache key of the `RUN bun run
build:deploy` layer, so that changing any Coolify variable and redeploying re-runs the
migrations instead of serving the whole step from cache. Both `ARG`s are declared in the
build stage, after deps, so the install layer stays cached.

A comment block at the top of the Dockerfile must state the rule that no third `ARG` may
ever be added, and why. budget-tracker enforces this with a test; this repo has no test
runner, so the comment plus the optional CI job below is the whole guard. That is a real
weakening of the guarantee and is noted in Risks.

### Repo changes

- `next.config.ts`: add `output: "standalone"`.
- `src/env.ts`: add `skipValidation: !!process.env.SKIP_ENV_VALIDATION`, and set
  `SKIP_ENV_VALIDATION=1` in the build stage only. Runtime validation is untouched, so a
  container started without `AUTH_SECRET` still fails loudly on boot.
- `src/app/layout.tsx`: stop deriving `metadataBase` from `process.env.AUTH_URL`, which the
  build stage will no longer receive, and take it from a committed site-URL constant
  (production domain in production, `http://localhost:3000` otherwise), with `AUTH_URL` kept
  as an override when set. My call, and the alternative was a third `ARG AUTH_URL`; keeping
  the ARG list at two is worth more than the indirection, since the domain is fixed.
- `package.json`:
  - add `"build:deploy": "next build && prisma migrate deploy"`;
  - change `"start"` to `"next start"`;
  - remove `"db:migrate:safe"`.
- Delete `scripts/db-migrate-safe.sh`. Evidence is in Constraints: its `UPDATE` has matched
  nothing on production since February.
- Add `.dockerignore`, modelled on budget-tracker's: `node_modules`, `.next`, `.git`, env
  files, editor directories, markdown except `README.md`, and this repo's extras
  `bible_readings.sql` and `old-db-scriptures.txt`.
- Optional, recommended, and my call to propose rather than decide: a path-filtered CI job
  that builds the image against a throwaway Postgres service container, so a broken
  Dockerfile or a broken migration is caught before a deploy. Not a required check. If the
  builder judges this out of scope for the first change, say so and leave it to a
  follow-up rather than half-doing it.

### Coolify changes, done by hand

Ordering matters and is my call: **switch the build pack before merging the PR, not after.**
Auto-deploy on push is enabled, so merging first would trigger one Nixpacks build of a commit
whose `start` no longer migrates, shipping an un-migrated container for the length of that
deploy. Switching the build pack first triggers no deploy by itself, and the merge webhook
then builds from the Dockerfile.

1. Switch the build pack from Nixpacks to Dockerfile.
2. Confirm "Inject Build Args to Dockerfile" stays off.
3. **Un-flag all six non-`DATABASE_URL` variables as build-time**, for production and
   preview: `AUTH_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, `RESEND_API_KEY`,
   `NODE_ENV` and `AUTH_URL`. They stay runtime variables. The two-ARG Dockerfile already
   keeps them out of the image, so this changes nothing about the build; it makes the
   guarantee structural instead of comment-enforced, which matters in a repo with no test
   runner to guard the ARG rule. Nothing in `next build` needs them once the `layout.tsx`
   change lands.
4. **Turn preview deployments off.** See Risks: with migrations in the build, a PR build
   migrates whatever its `DATABASE_URL` names, and that is very likely production today.
5. `NIXPACKS_NODE_VERSION` becomes dead; remove it from both production and preview.
6. Redeploy, then verify the new image: count the eight variable names in `docker history`
   and `Config.Env` (expect only `DATABASE_URL`, and only in history), and list `/app` for
   env files. Names and counts only, never values.
7. Delete the old tainted image by full ID once no container uses it.

## Risks

- **`DATABASE_URL` stays in the image history.** Accepted, and the reason approach B was
  considered. If the database password is ever rotated, old images hold the old one.
- **No automated guard on the `ARG` rule.** A future edit could add a third `ARG`. With the
  six variables un-flagged as build-time, Coolify no longer passes them, so such an `ARG`
  would receive nothing and the leak would not return by that route alone: it would take an
  `ARG` *and* a variable re-flagged as build-time. The CI job above remains the cheapest
  direct mitigation.
- **Image rollback runs old code against a migrated schema.** Coolify keeps two rollback
  images; rolling back after a schema change is not safe without a matching database
  restore. Worth a line in the repo README.
- **`include_network_hosts_in_build` is load-bearing.** Turning it off, or moving this
  application to a dedicated build server, removes the `--add-host` entries and the build can
  no longer resolve the database. The deploy then fails at `migrate deploy`, which is loud
  rather than silent, but the cause would not be obvious. Worth a line in the README.
- **The `--add-host` set is part of the BuildKit cache key.** Coolify's own comment notes
  that a container joining or leaving the `coolify` network forces a full rebuild. Harmless,
  but it explains occasional slow deploys that look unrelated to the commit.
- **Preview deployments would otherwise migrate, probably against production.** A preview
  build uses the same Dockerfile and its own `DATABASE_URL` entry, so with migrations in the
  build, opening a PR would run `migrate deploy` against whatever that entry names. The
  server has a `bibletracker2026` database and no preview-shaped one, so it most likely
  points at production. Reading the value to confirm would pull a live credential into an
  agent transcript, which is how `AUTH_GOOGLE_SECRET` leaked on 2026-11-29, so it was not
  read. Previews are therefore switched off as part of this change rather than verified.
  Re-enabling them needs a separate preview database first (see Follow-ups).
- **Bun 1.2.22 in the image versus 1.3.5 locally.** Pinning to CI is the conservative
  choice; if the build fails on the older Bun, raise both CI and the image together rather
  than only the image.

## Left to the builder

- Whether the runtime stage needs `openssl`, determined by testing rather than assumed.
- Exact non-root user and group setup in the runtime stage.
- The precise `.dockerignore` list beyond the entries named above.
- Whether the CI image-build job lands in this change or a follow-up.
- Commit and PR structure.
- The exact shape of the site-URL constant replacing `process.env.AUTH_URL` in `layout.tsx`.

## Follow-ups, deliberately not in this change

- **A separate preview database**, after which preview deployments can be turned back on.
  Until then PRs for this app get no preview environment.
- **Rotating `AUTH_GOOGLE_SECRET`**, partially exposed in an agent transcript on 2026-11-29.
- **Moving access-group-staff to a Dockerfile.** Same leak, same shape, its own change.

## Verification ownership

Post-deploy verification (counting variable names in `docker history` and `Config.Env`,
listing `/app`, deleting the old tainted image by ID) runs over SSH to the `vps` host, which
this session has. It is not delegated to a person.
