# Running it, sign-in, test stacks and the traps

Local set-up, ports, the three e2e stacks, GoTrue and CI. Moved word for word out of the root `CLAUDE.md` on 2 Jan 2027, so that it is read when needed and not loaded in every session.
Section numbers: 1, 2, 3, 9, 10 in [build-log.md](build-log.md), 4 in [architecture.md](architecture.md), 5 in `apps/web/CLAUDE.md`, 6 in the root `CLAUDE.md`, 7 in [running.md](running.md), 8 in [deploying.md](deploying.md).

## 7. Running it

Requirements: Node 22, pnpm 10, Docker.

```bash
pnpm install
# infra: from infra/, with the root .env
docker compose -f docker-compose.yml -f docker-compose.dev.yml --env-file ../.env up -d postgres minio auth mailpit
pnpm build                       # seed runs dist/seed.js; web types against package dist
pnpm db:migrate
pnpm --filter @stoop/db seed
pnpm dev                         # web :3001, API :3000
```

- **Logins (dev seed only):** `dev@stoop.local` (owner) and
  `ada@stoop.local` (member), password `stoop-dev-pass`, workspace
  "Acme Product" (`acme-product`). The seed refuses to run in production.
- Root `.env` for local dev: `APP_URL=http://localhost:3001`,
  `STOOP_API_ORIGIN=http://localhost:3000`, `AUTH_JWT_SECRET` (the same value
  GoTrue gets), `AUTH_INTERNAL_URL=http://127.0.0.1:9999`. GoTrue reads
  `APP_URL` from the same file, and its issuer must be `APP_URL/auth/v1`.
  Dev mail lands in Mailpit (http://localhost:8025). The seed creates its two
  accounts through GoTrue's admin API, so GoTrue must be up. `APP_URL` must be
  the **browser** origin. Next only installs its `/api/trpc`,
  `/api/ai`, `/api/invitations`, `/api/media`, `/api/setup`, `/api/sign-in`, `/auth/v1` rewrites when `STOOP_API_ORIGIN` is set;
  `/api/health` is on :3000 only.
- Dev ports: Postgres 5433, MinIO 9002/9003 (Valkey 6380 only if you start it
  and set `VALKEY_URL`). e2e stack: Postgres 55432, MinIO 59000, GoTrue 59999,
  Mailpit 51025 (SMTP) / 58025 (API), app 3100/3101; it runs without Valkey,
  the default self-host shape. The fresh-install stack (`E2E_FRESH=1`):
  Postgres 55442, MinIO 59010, GoTrue 59989, Mailpit 51035/58035, app 3110/3111.
  The hosted stack (`E2E_HOSTED=1`, `test:e2e:hosted`): see §8.
- **Sign-in (Phase 2, done Oct 30):** GoTrue (`supabase/auth`, pinned digest)
  owns accounts in the `auth` schema; `infra/postgres/auth-init.sql` makes its
  role (`supabase_auth_admin`, password `AUTH_DB_PASSWORD`) and schema, and
  the base compose now refuses to start Postgres without that password.
  Migration `0003` keeps `public.users` in step through triggers on
  `auth.users`, bound by `runMigrations` after every run (GoTrue may start
  after the app); since `0005` that run also creates any missing profile. `auth-profile.integration.test.ts` needs a real GoTrue:
  `TEST_GOTRUE_URL` + `TEST_GOTRUE_JWT_SECRET` (CI starts one; locally run the
  image with `--network host` against the test database after applying
  `auth-init.sql`; GoTrue tokens carry no issuer unless `GOTRUE_JWT_ISSUER`
  is set, and the verifier requires `APP_URL/auth/v1`). It skips loudly
  without them. Server side (step 3): `AUTH_JWT_SECRET` + `AUTH_INTERNAL_URL`
  (self-host) or `SUPABASE_URL` + `SUPABASE_SECRET_KEY` (hosted) turn it on;
  `resolveActor` reads an `stp_` bearer token, else the `sb-stoop-auth-token` cookie,
  sockets also call `stoop_auth_session_alive`, `packages/server-core/src/sign-in.ts`
  picks the mode, and `apps/server/src/sign-in.ts` proxies `/auth/v1/*` to GoTrue (never `/admin`, cookies stripped, caller IP in
  `X-Stoop-Client-Ip` for GoTrue's rate limits).
  Step 4: the web signs in through GoTrue only (`lib/auth-client.ts`,
  `@supabase/ssr` with the fixed cookie name; runtime `AuthConfig` from the
  root layout, page origin on self-host); `/auth/callback` (PKCE, in the
  browser) and `/auth/confirm` (token hash); `middleware.ts` guards `/w`;
  tRPC waits for `whenAuthReady()`. Invitation redeem creates the account
  through the GoTrue admin API. Compose has the `auth` service, started by
  `infra/auth/entrypoint.sh` (sign-up only with SMTP; providers only with both
  halves; email links under `/auth/v1/verify`, which GoTrue gets wrong by
  default). Mail settings are `SMTP_HOST/PORT/USER/PASSWORD` and
  `MAIL_FROM_ADDRESS/NAME` (the old `SMTP_URL`/`SMTP_FROM` are gone).
  `restore.sh` runs `postgres/auth-owner.sql`, because a `--no-owner` restore
  would leave GoTrue unable to read its own tables. e2e: accounts via the admin
  API, sessions via `e2e/auth.ts` (`signInContext`; cookie chunked like
  `@supabase/ssr`), sign-up through Mailpit.
  Step 5: first owner by setup link: `packages/auth/src/setup.ts` (token =
  HMAC of `stoop:first-owner:v1` under `AUTH_JWT_SECRET`, first 32 base64url
  characters; `install.sh` derives the same with openssl, and a test pins the
  two), `apps/server/src/setup.ts` (`GET /api/setup`, `POST /api/setup/owner`,
  self-host only, advisory lock, 403/410), the boot log line, and the `/setup` page.
  `pnpm --filter @stoop/web test:e2e:fresh` runs `e2e/fresh/` on a second
  stack (`E2E_FRESH=1`: own ports, emptied first, no SMTP), as CI does.
  Step 6: the app emails invitations when `SMTP_HOST` + `MAIL_FROM_ADDRESS`
  are set (`server.ts` builds the mailer, `ctx.mailer`/`ctx.appUrl`;
  templates via `@stoop/mail/templates`, so `@stoop/api` never loads
  nodemailer). `invitation.list` returns `sendsEmail` and People says which
  applies; the link is always shown too. The main e2e stack sends to Mailpit
  (the collaboration spec reads the invitation there), the fresh one does not.
  Dev: root `.env` `SMTP_HOST=127.0.0.1`, `SMTP_PORT=1025`.
  Step 7: sign-in link (`signIn.link`, existing accounts only; `otp_disabled`
  answered as sent), `/forgot-password`, `/reset-password` (form only for a
  session whose token has `amr: recovery`, `lib/auth/recovery.ts`), and
  Profile's "Email and password" (`AccountSecurity.tsx`; current password
  checked with a throwaway grant). Every email link carries `flow=` so
  `/auth/callback` says the right thing when opened in another browser
  (`lib/auth/callback.ts`). `GET /api/sign-in/options` → `{ email }` hides
  what can't arrive. Subjects, one-hour links and secure email change are
  defaults in `infra/auth/entrypoint.sh` (all stacks). GoTrue facts from the
  spike: one email per address per minute (e2e sets 1s), a password change
  ends every other session, an address change needs both links. No-email
  reset is the SQL in SETUP.md, tested in `auth-profile.integration.test.ts`.
  Step 8 (Oct 30): better-auth removed (code, `/api/auth`, `BETTER_AUTH_*`,
  tables dropped by generated `0006`; `users.email_verified` stays). No
  sign-in server configured = API tokens only, warned at boot. The Helm chart
  has no GoTrue until Phase 6 and says so. `AUTH_ATTEMPTS_PER_MINUTE` now sets
  the server's own limiter (tokens, setup link, redeem). Hosted email templates
  in `infra/supabase/templates/` (`hosted.md` step 5). Tests share one
  database and one GoTrue across packages running at once: never mutate
  shared state like triggers in a test (a dropped trigger broke other
  packages' sign-ups, Oct 30).
- **Valkey is optional** (Oct 28). Without `VALKEY_URL` the server uses
  `createInProcessValkey` (`packages/realtime/src/memory-store.ts`) for
  presence, huddles, the bus and the relay, and `createMemoryRateLimiter`;
  `/api/health` reports `realtime: in-process`. Correct for one replica only;
  more than one needs Valkey (compose profile `valkey`).
- Database suites locally (they skip without `DATABASE_URL`): with the
  e2e stack up, `docker exec stoop-e2e-postgres-1 psql -U stoop -d
  stoop_e2e -c "create database stoop_test"`, pipe
  `infra/postgres/auth-init.sql` into it with `-v AUTH_DB_PASSWORD=x`,
  then `DATABASE_URL=postgres://stoop:stoop_e2e@127.0.0.1:55432/stoop_test`
  for `pnpm db:migrate` and `pnpm test`. Docker Hub rate-limits cloud
  containers (429): `{"registry-mirrors":["https://mirror.gcr.io"]}` in
  `/etc/docker/daemon.json` and a dockerd restart pulls through Google.
- Gates: `pnpm lint` (Biome 1.9), `pnpm typecheck`, `pnpm test`, `pnpm test:e2e`,
  `pnpm license:check`. CI jobs: Lint·Typecheck·Test (which also reruns the database
  suites through PgBouncer in transaction mode, `.github/pgbouncer/`, with migrations on
  `TEST_MIGRATION_DATABASE_URL`), End to end, Helm chart,
  License policy, Provenance guard; Release builds multi-arch on native runners and
  smoke-tests the image; Deploy is inert until `DEPLOY_HOST`/`DEPLOY_SSH_KEY`/
  `DEPLOY_KNOWN_HOSTS` exist.

**Gotchas that cost hours:**

- Read each gate's exit code (`cmd; echo "lint=$?"`). Twice "lint ok" was printed by
  an `echo` after a failing command and CI went red.
- `biome check --write` silently skips "unsafe" fixes.
- `apps/server` loads `@stoop/api`, `@stoop/auth` and `@stoop/server-core` from
  **dist**: rebuild them and restart after edits (`tsx watch` only watches `apps/server/src`).
- Never run `next build` while `next dev` is running (corrupts `.next`).
- `apps/web/next.config.ts` must import nothing local. Next resolves a local
  `.ts` import there only when the process runs from `apps/web`; the image
  runs the server from `/app`, and every image from Oct 27 to 30 crashed on
  boot with "Cannot find module './lib/markdown-pages'". Vercel and e2e run
  from `apps/web`, so only Release's smoke test saw it. Guarded by
  `apps/server/src/web.test.ts` and `apps/web/lib/next-config.test.ts`.
- Release (image build + smoke test) runs only on `main`, never on PRs:
  read it after every merge.
- `pnpm test:e2e` rewrites the tracked `apps/web/next-env.d.ts` — revert it before
  committing.
- e2e stack ports (51025–59999) sit inside Linux's ephemeral range, so an
  outgoing connection can hold one when a stack starts ("address already in
  use"; failed the fresh suite on `main`, Nov 19). CI reserves them
  (`E2E_RESERVED_PORTS` in ci.yml); `apps/web/lib/e2e-ports.test.ts` fails if a
  new stack port is not covered.
- A push to `main` cancels the running CI's e2e job. Push after the last run
  finishes; don't claim green for a cancelled run.
- Turbo strict env mode strips undeclared vars — add them to `turbo.json`.
- Stale `.tsbuildinfo` with deleted `dist/` makes `tsc --build` emit nothing.
- Fastify `maxParamLength` must stay raised (in `routerOptions`) or large tRPC
  batches fail as "not found".
- MinIO publishes no public images any more (Docker Hub, then quay.io from Oct 2026 — anonymous
  pulls get 401). Use `cgr.dev/chainguard/minio@sha256:113218d9…` (pinned digest, multi-arch, runs as
  uid 65532; the `mc ready local` health check works).
- Owner's Mac: no `timeout` command; zsh `path` variable is tied to `PATH`; never
  put the repo in an iCloud-synced folder (files become 3-second network fetches —
  why it moved from `~/Documents` to `~/Downloads`); Docker Desktop restarts via
  `/Applications/Docker.app`; disk has filled up before — check `df -h`.
