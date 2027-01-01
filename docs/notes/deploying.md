# Deploying and the hosted edition, in detail

The runbooks are in `docs/deploy/`. Moved word for word out of the root `CLAUDE.md` on 2 Jan 2027, so that it is read when needed and not loaded in every session.
Section numbers: 1, 2, 3, 9, 10 in [build-log.md](build-log.md), 4 in [architecture.md](architecture.md), 5 in `apps/web/CLAUDE.md`, 6 in the root `CLAUDE.md`, 7 in [running.md](running.md), 8 in [deploying.md](deploying.md).

## 8. Deploying

- **AWS**: `docs/deploy/aws.md` — one EC2 (t3.small, Ubuntu 24.04), the compose stack,
  Caddy for real TLS. Amplify and App Runner were rejected: this is one process
  holding WebSockets, Hocuspocus and timers. Repo and GHCR image are private, so
  files go up by `scp` and the box needs `docker login ghcr.io` with `read:packages`.
  Not yet run by the owner.
- **Free**: Oracle Cloud Always Free ARM (`docs/deploy/free.md`).
  The stack idles at ~420 MB. Render/Railway sleep, serverless can't hold sockets.
- **Hosted migrations**: `.github/workflows/migrate.yml` on `main` (paths
  `packages/db/drizzle/**`, `migrate.ts`, `harden.sql`) or by hand: Postgres
  17 client, a `pg_dump` snapshot as a 14-day artifact (private repo only),
  `migrate.js`, then `harden.sql` (must print its "verified" line). Inert
  without the `MIGRATION_DATABASE_URL` secret (session pooler, `postgres`).
  Migrations must be additive: Vercel deploys the same merge alongside.
- **Helm** chart at `infra/helm/stoop` (two DB roles, migrations as a hook, no
  generated secrets so `ENCRYPTION_MASTER_KEY` survives upgrades).
- **MCP**: the old name `@sprintwire/mcp@0.1.0` is on npm; `@stoop/mcp` is not
  published yet (needs the owner's npm login; then deprecate the old one). CI
  publishes on `v*` tags via trusted publishing (`docs/releasing.md`).
- **Hosted mode (Cloudflare + Vercel + Supabase, $0)** — built in Phase 3,
  first deploy pending; runbook `docs/deploy/hosted.md` (env table, Jantahr-style
  domain, `VERCEL_PROTECTION_BYPASS` for the Worker while the project has its
  login screen, Supabase asymmetric keys, known limits). Self-host is
  unaffected. The public pages are switched on by `STOOP_EDITION=cloud`.
  - Done: `apps/edge` Worker — `WorkspaceHub` DO (the gateway's protocol),
    `DocRoomObject` DO (Hocuspocus wire protocol, so the editor is unchanged),
    `Ticker` DO (alarm → `/api/internal/tick`). Shared vocabulary in
    `packages/realtime`: Ed25519 tickets (`ticket.ts`), HMAC-signed app↔edge
    calls (`internal-auth.ts`), `createHttpBus`, `edge-contract.ts`; the socket
    frame schema now lives in `packages/realtime/src/protocol.ts`.
    `infra/supabase/harden.sql` (run after every migration).
  - Tests: `pnpm --filter @stoop/edge test` (Node, cores + real
    HocuspocusProvider) and `test:workerd` (real workerd via `wrangler dev`
    against a stand-in app; in CI).
  - Sockets on the edge authenticate with a first-frame ticket, not the cookie
    (the edge is another host); recorded in the PROJECT.md decision log.
  - Done in Phase 3 so far: `server-core`, pooler-safe client, shared rate
    limits, tickets, the internal endpoints, the job clock, and the API inside
    Next: `apps/web/app/api/[...path]/route.ts` → `lib/hosted-api.ts`, inert
    (404, server never loaded) unless `STOOP_HOSTED=true`; then
    `@stoop/server-core/hosted` (`createHostedApp`, `loadHostedEnv`) builds
    everything once per instance. Hosted settings on top of the shared ones:
    `STOOP_HOSTED`, `EDGE_URL`, `EDGE_INTERNAL_KEY`, `EDGE_TICKET_PRIVATE_KEY`
    (they are not in `.env.example`: self-host never reads them). Only
    `x-real-ip` is trusted there (`trustedRequest` drops `cf-connecting-ip`
    and `x-forwarded-for`, which a client can set on Vercel). Not served
    hosted: `/api/setup*`, `/auth/v1` (browsers go to Supabase). `server-core`
    is in `serverExternalPackages`, so Next does not bundle it. S3 checksums
    are `WHEN_REQUIRED` everywhere (R2 refuses SDK checksums on presigned PUTs).
  - The browser side (step 8): `realtimeConfigFromEnv` (root layout →
    `Providers` → `RealtimeProvider edgeUrl`, read per request) is
    `{edgeUrl}` only with `STOOP_HOSTED=true` and `EDGE_URL`. Hosted,
    `lib/realtime/routed.ts` holds one ticketed socket per workspace
    (`/realtime?ws=`; topic → workspace from `stp:1:<ws>:`), each a
    `createRealtimeClient` with `authenticate`: ticket first frame, nothing
    else until `ready`, 4401 → new ticket, 4403 → stop and a `revoked`
    error. `DocumentEditor` uses `/collab?room=<ws>:<doc>` with a
    `realtime.collabTicket` token and rebuilds the provider after a refusal
    (≤ 5, then "Can't connect"); the count resets on `onSynced`, not on
    `connected` (that fires before authentication). `RealtimeProvider`'s
    context memo must include the forced re-render, or a client that stays
    `closed` until first use is never handed to anyone.
  - Step 9, the whole e2e suite in hosted mode (`pnpm --filter @stoop/web
    test:e2e:hosted`, CI job "End to end (hosted)"): `next build` + `next
    start` with `STOOP_HOSTED`, Postgres behind PgBouncer (transaction
    mode), GoTrue signing with a per-run ES256 key behind
    `e2e/hosted/gateway.mjs` (Supabase's `/auth/v1` front: secret key →
    service token, CORS, client IP), MinIO for R2 (bucket made by the stack
    script), and the Worker in `wrangler dev`. Ports: Postgres 55452,
    PgBouncer 55453, MinIO 59020, GoTrue 59979, gateway 59978, Mailpit
    51045/58045, web 3121, edge 3122. Self-host-only specs are left out in
    `playwright.hosted.config.ts` (on each project: a project's own
    `testIgnore` replaces the top-level one) or `test.skip(HOSTED, why)`.
  - What it found, all fixed: (1) a signed-out session could still get a
    ticket for up to an hour, so tickets now require a live session
    (`createTicketIssuer({ isLive })`); (2) nothing woke the edge's clock,
    so `ctx.wake(at)` (`lib/wake.ts`, after commit) pokes the Ticker when a
    message or reminder is scheduled; (3) a change committed between a
    view's first read and its subscription being live was lost, so
    `subscribe(topic, listener, onLive)` / `useTopic(…, onLive)` reads again
    on each `ack` (also after reconnects); (4) that liveness check first ran
    on the shared pool from inside a procedure and deadlocked the
    three-connection hosted pool.
  - Step 10 (Nov 18): the docs, and `workspace.removeMember` now emits
    `member.removed` on `topics.membership`, so both socket servers cut the
    removed person off at once (it had been an open item since Phase 1).
  - Next: the Phase 3 PR, then the first deploy.
