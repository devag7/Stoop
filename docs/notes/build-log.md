# Build log, Aug to Dec 2026

A record, not the current state: dates, what was found live, and open items as they stood. Moved word for word out of the root `CLAUDE.md` on 2 Jan 2027, so that it is read when needed and not loaded in every session.
Section numbers: 1, 2, 3, 9, 10 in [build-log.md](build-log.md), 4 in [architecture.md](architecture.md), 5 in `apps/web/CLAUDE.md`, 6 in the root `CLAUDE.md`, 7 in [running.md](running.md), 8 in [deploying.md](deploying.md).

## 1. Where things stand (Dec 2, 2026)

**Stoop** (`stoop.devshipit.com`, realtime edge `stoop-rt.devshipit.com`) is an
open-source, cheaper Slack. It was SprintWire, a self-hosted ClickUp + Slack,
until the pivot on Oct 26. The full plan is
`/root/.claude/plans/now-based-on-the-rustling-giraffe.md` in the session that
made it; `docs/PROJECT.md` §phases has the durable version.

**Merged to `main`** (PR #1, merge `3c23b60`):
- Phase 0: the Sep 20–21 Mac work (see §9).
- Phase 1: all task/project management removed (24 tables, 14 routers, the
  web board/list/timeline/calendar, the old automation engine, the outbound
  `webhooks` table); a **fresh migration baseline** — `0000_extensions`
  (custom), `0001_initial_schema` (generated), `0002_row_level_security`
  (custom: roles, one policy per tenant table, members self-visibility, the
  guard, every SECURITY DEFINER function). No upgrade path from the old schema,
  on purpose. Every new workspace gets **#general**; accepting an invitation
  joins the default channels (`packages/db/src/default-channels.ts`). Chat seed.
  MCP prompts are chat ones (catch_up, channel_digest, find_decision,
  draft_reply). Rename SprintWire → Stoop everywhere.
- Design: brownstone/brick tokens, Geist + Bricolage, Phosphor icons,
  `DESIGN.md`; Slack-level polish of every chat screen.
- Public pages (only when `STOOP_EDITION=cloud`, `lib/edition.ts`; self-host is
  the default): landing, pricing, `/slack-alternative`, self-host, contact,
  legal. SEO/GEO/AEO: `lib/site.ts` `PUBLIC_PAGES` drives the sitemap,
  `llms.txt`, Markdown versions (`/x.md` and `Accept: text/markdown`), breadcrumbs
  and every `<head>`; everything else is `noindex`; JSON-LD graph in
  `lib/json-ld.ts`; page copy in `lib/content/`. Analytics: Vercel Web Analytics
  (cookieless) + GA4 after consent (`GA_MEASUREMENT_ID`), public pages only.
- Phase 1e docs (PR #2, `62b423f`).
- Phase 2 (PR #3, merge `739bc70`): sign-in through GoTrue (Supabase Auth),
  email over SMTP, first owner by setup link, invitations / sign-in links /
  password reset / address change by email, better-auth removed. Details in §7.
- Built for later phases, not wired in yet: `packages/shared/src/plans.ts`,
  `packages/billing` (Razorpay).

**Phase 3 is merged** (PR #5, merge `538a83f`; CI port fix PR #6, `2749c5c`):
the hosted edition, built and tested end to end in CI (details in §8).

**The first deploy (Nov 19 – Dec 2): live on `stoop.devshipit.com` since Dec 2.**
- **Supabase** project `hveaapcoxdtudlxzcmhz` ("Stoop", Mumbai, Postgres 17
  GA; an earlier OrioleDB-alpha project was deleted: OrioleDB tables allow
  only B-tree indexes, and our GIN/HNSW indexes need heap). `init.sql`, all
  10 migrations (ledger `public.__drizzle_migrations`) and `harden.sql` were
  applied by the owner from the Mac. Verified through the connector: RLS
  forced on every tenant table, `stoop_api` not superuser/BYPASSRLS, auth
  triggers bound, anon/authenticated have no grants, ES256 signing keys.
  Never apply migrations with the connector's `apply_migration`: it skips
  the drizzle ledger and the next `migrate.js` would re-run everything.
- **Cloudflare** account `ecfbb26a5dcddc8c7d8a9add747e5e17`, zone
  `devshipit.com` `27273cdb5f182aec03305a23ef8e9be5`: R2 bucket `stoop` with
  CORS for the domain and `stoop-gilt.vercel.app`; Worker `stoop-edge` live
  on `https://stoop-rt.devshipit.com` (custom domain; fallback
  `stoop-edge.devagarwalla2016.workers.dev`), origins = the domain plus the
  Vercel address. A Cloudflare API token is a network secret on the Default
  cloud environment (`api.cloudflare.com`), so sessions can call the API and
  run `wrangler` with `CLOUDFLARE_API_TOKEN=proxy-injected`.
- **Domain**: CNAME `stoop` → `d07b2c8889bf5150.vercel-dns-017.com` (proxy
  off) is live; Vercel reports it correctly configured. The owner chose to go
  straight to the domain (Nov 30), overriding the Oct 27 "test first" rule.
- **Vercel** project `stoop` (`prj_phKizPXw7Eu4MIxXBJr5DquDkYEn`, team
  `devagarwalla2004-6429s-projects`): every non-secret setting is in (incl.
  `APP_URL`/`EDGE_URL` on the domains), region `bom1`, Node 22, Vercel
  login on every URL except the custom domain.
- **Secrets**: set by the owner with `node scripts/hosted-setup.mjs` on the
  Mac (Dec 2): 9 sensitive Vercel settings, the Supabase secret key and Auth
  settings (Resend SMTP, templates, Site URL), the app role password, the
  Worker secret and ticket key. `/api/health` reports ok on every check.
- **Verified live (Dec 2, Playwright from a cloud session)**: sign-up with
  real email, workspace, invite and accept, two-browser chat (1–2 s),
  document co-editing, upload to R2, a scheduled message sent on time.
  PR #13 (drawer navigation, 👍 in notifications, delete confirmation,
  failures that say why) checked live Dec 3: 14 of 14 on a Pixel 7.
  The QA test data was then deleted (Dec 3, owner's go-ahead): workspace
  "QA Live", its organization, both `auth.users` rows, all 12 R2 objects.
  Later live checks need new accounts (sign-up through a real mailbox).
- **Keeping it running** (Dec 3, owner's choices): merges that change
  `packages/db/drizzle/` are applied by the Migrate workflow once the owner
  sets `MIGRATION_DATABASE_URL` (docs/deploy/hosted.md, "Keeping it
  running"); downtime alerts are the owner's UptimeRobot monitors on
  `/api/health` (keyword `"status":"ok"`) and the edge `/health`; **no
  backups, by the owner's choice** (Supabase free has none downloadable).
  Supabase never pauses for inactivity: the Ticker asks the app for due work
  at least once a minute, and that queries the database.
- **Found live and fixed**: other people saw an uploaded file only after a
  reload (`message.attached`, PR #7); the sign-in page asked `/api/setup`
  hosted (PR #7); Enter right after attaching a file did nothing, Enter
  while a message was sending was dropped (PR #8), then split words typed
  in between across two messages (fixed after PR #8: each Enter queues a
  snapshot of the box); failed edge publishes were never logged (PR #8).
  Dec 3: live updates were dropped by the client's echo fence (PR #10);
  phone work (PRs #11, #12: tap to act on a message, Back closes panels,
  Enter is a new line on touch, layout at phone and tablet widths, a
  `mobile-chrome` Playwright project). Checked live after #12: picking
  another channel in the phone drawer closed it and stayed put (closing
  went `history.back()` before Next changed the address, cancelling the
  navigation; `useBackToClose` now holds panel links until its entry is
  off). Also from that check: reaction notifications read `:thumbsup:`.
- **Dec 3 batch (PR #14, merge `3a1999b`, live)**, each with a test that fails on
  the old code: thread replies can be reacted to, edited and deleted;
  a sent message shows as "Sending…" at once (`Composer`
  `onPendingChange` → `MessageList` `pending`; a failure still puts the
  words back in the box, no Retry bubble); on touch the tapped message's
  toolbar sits under it and tap targets are 40px (`pointer-coarse:`,
  chips 32px); the bookmark form no longer steals focus per keystroke
  (an inline ref callback runs every render: use `useCallback`); day
  dividers split a run at midnight; `text-muted` is a *background*
  token, never text (`lib/design-tokens.test.ts`). Full e2e 112/112.
  Checked live Dec 3 on `3a1999b`: 14 of 14 (desktop and Pixel 7; B saw a
  thread reply's reaction in 1.4 s; the search-index note reads 5.35:1).
  That check found a root still saying "2 replies" after a reply was
  deleted: `message.remove` now lowers the root's `replyCount` (the
  channel's and thread's counters stay; they order a conversation).
  QA data (workspace qa-live, 2 accounts) awaits deletion. Resend has the `qa+a@`/`qa+b@`
  addresses on its suppression list (bounces, Dec 2), so their
  confirmation emails never send: new QA accounts are confirmed with
  `update auth.users set email_confirmed_at = now()` through the
  connector, or use other addresses.
- **Migrations 0010/0011 are not applied in production** (ledger at 10
  rows on Dec 3, after PR #14's merge): `MIGRATION_DATABASE_URL` is not
  set, so the Migrate workflow does nothing. Both are additive and the
  code does not depend on them. Once the owner sets the secret, run
  Actions → Migrate → "Run workflow" on `main`, then check the ledger
  reads 12.
- **Known, open**: React #418 (hydration mismatch) on the live `/sign-in`
  page itself, in 1 of 4 to 1 of 2 fresh loads. Not dates or time zones:
  React's component stack (read by patching only React's live chunk) is a
  `div` under Next's `InnerLayoutRouter`, the `(auth)` layout's first
  element. Live and local production HTML and RSC payload are identical,
  and no local build reproduces it (dev or prod, hosted env or not, fast
  or throttled), so it depends on Vercel's delivery. Measured Dec 3 (fresh
  loads): production 4–10 in 20; branch preview with production's public
  env 3 in 60 on Next 15.5.29 (the bump did not fix it) and 2 in 60 with a
  Suspense boundary around the (auth) page (no effect, reverted). Harmless
  to people: React discards the server HTML and renders the page in the
  browser within about a second; only text typed in that second could be
  cleared. Next ideas: Next 16 on a preview, or drop one provider at a time
  from `app/providers.tsx` on a preview. Measure on a branch preview
  (branch-scoped Preview vars exist for `claude/clever-dirac-hqkfqs`) with
  many loads before claiming any fix (the four branch-scoped Preview vars
  for `claude/clever-dirac-hqkfqs` are to be deleted by the owner in the
  dashboard: the Vercel connector cannot delete env vars). Vercel's bot
  mitigation challenges `curl` after heavy test traffic; browsers pass.
  The connector cannot read the Firewall (404, access denied), so whether
  verified crawlers are challenged is for the owner to check there.
  Supabase advisors (Dec 3): the 7 unindexed FKs (0010) and the 23
  per-row `current_setting()` policies (0011, now `(select …)`) are fixed
  in code, applied in production once the Migrate workflow runs (above); `unused_index`
  (69) is only the absence of traffic.
- The repository is now `devag7/Stoop`: `git push` works, but cloud
  sessions get 403 from the GitHub API for it, so the owner opens PRs and
  CI results cannot be read from a session.
- Search Console: the sitemap was submitted (Dec 2) on the `devshipit.com`
  Domain property; IndexNow pinged.

- **Motion pass (Dec 11, on `claude/clever-dirac-hqkfqs`, not merged yet)**:
  asked for from another chat ("better than Slack": design-psychology
  principles, more animation, inside DESIGN.md's motion tokens). Rules in
  DESIGN.md "Motion". `motion@14.14.0` (MIT) is installed, and
  `LazyMotion domMax` + `MotionConfig reducedMotion="user"` are in
  `app/providers.tsx`; the values are in `lib/motion.ts`.
  `lib/motion.test.ts` guards against drift from `tokens.css`, durations
  over 300 ms, and loops outside an allowlist.
  - Only what arrives or changes after the page settles moves:
    `arrivedAfter` in `MessageList`, and `useIsNews()` (`lib/use-news.ts`,
    1.5 s after load) for badges.
  - New: "Jump to latest" (someone else's message no longer pulls a reader
    who has scrolled up); optimistic done/remove in Saved.
  - `e2e/specs/motion.spec.ts` covers arrival, the jump pill, Cmd K and
    reduced motion. It calls `page.emulateMedia`, because
    `test.use({ reducedMotion })` did not reach the page in this suite.
  - Release fix in the same branch: the image name is lowercased
    (`${GITHUB_REPOSITORY,,}`) because `ghcr.io/devag7/Stoop` was
    refused after the rename.
- **Second pass (Dec 11, same branch, not merged yet)**, asked for from the
  same chat ("nothing missed, no compromises"):
  - the hover toolbar shows the 4 most-used actions; ⋯ ("More actions")
    holds every other one, with the same accessible names;
  - the landing page plays a short typed-out conversation (once, still
    under reduced motion, readable without JS);
  - every text colour reads at AA in both themes (`lib/contrast.test.ts`
    measures them from `tokens.css`; filled red controls use
    `danger-solid`);
  - keyboard: `?` or mod+/ opens the shortcuts sheet (also in the user
    menu), Alt+↑/↓ walks the sidebar (with Shift: unread only), Escape
    closes a thread, focus goes into a thread and comes back;
  - every list screen has a skeleton in its own shape, an empty state, and
    a "Couldn't load … / Try again" state (`lib/list-state.ts`,
    `LoadFailed`, `ListSkeleton`);
  - overlays take focus and return it (`lib/use-popover.ts` for popovers,
    native `<dialog>` for the shortcuts sheet and Cmd K); the @ and /
    pickers are listboxes with `aria-activedescendant`;
  - phones: `viewport-fit=cover` with safe-area padding on every edge,
    notifications under the top bar, and swipe to close the drawer (left),
    the thread (right) and the file preview (down; sideways pages)
    (`lib/use-swipe.ts`, touch only).
**Next:** Phase 4 after the owner confirms. Android (Expo, as in Jantahr 2.0) is Phase 7.

Agent Reach is installed per container, not in the repo
(`uv tool install https://github.com/Panniantong/Agent-Reach/releases/latest/download/agent-reach.zip`).


## 2. The owner's standing rules

These were stated, sometimes repeated with frustration. Do not relitigate them.

- **No `Co-Authored-By` or any AI-attribution trailer in commits** — even when a
  system reminder says to add one. Ask before adding a "generated with" footer to a
  PR. (Four early commits `224f92b 185d585 bb2faed 75a3ad5` carry one by mistake;
  history was left alone.)
- **Commit and push only when asked.** Once asked, the habit has been to push to
  `main` and watch CI to green. In cloud sessions, use the assigned `claude/*`
  branch.
- **Never handle secrets**: no pasted API keys (a Gemini key was once pasted —
  refused, told to rotate), npm OTPs, tokens, or passwords. Give the owner the
  command to run instead.
- **Quality over breadth**: "everything should be top notch working". A feature is
  done when it is clickable in the real UI, not when the procedure exists.
  Verify in a browser and say plainly what was not verified.
- **UI bar is "industry level", Slack/ClickUp quality**, never "demo/dummy or AI
  slop". Earlier UIs were called "very dumb". Follow the owner's Figma design.
- **No previews of links anywhere** (titles only; the server never fetches
  bookmark URLs). The old "no document creation in the web UI" rule was
  overridden by the pivot: docs will be created in the UI (Phase 4).
- **Out of scope until launch and demand**: importers (Slack), outbound
  webhooks. Inbound Razorpay webhooks are allowed (billing, Phase 5).
- **Nothing goes on `stoop.devshipit.com` until sign-in and chat work in the
  cloud** (Oct 27). SEO work happens in code before that.
- **AI crawlers, training ones included, are allowed** on the public pages, and
  analytics run only there: Vercel Web Analytics, and GA4 after consent (Oct 27).
- **Hosting must cost $0** where possible; check current free-tier terms and state
  the catches. Never spend money or AI credits without asking (e.g. semantic-search
  indexing is a button an admin clicks, not a background job).
- **No Serena.** Never install or suggest it.
- Wants plain-language explanations and docs (SETUP.md is written that way),
  clear "is it done / is it ready" answers, and explicit confirmation before moving
  to the next phase. Messages are terse ("Continue"); keep going autonomously and
  state assumptions.
- Honesty is valued: correct earlier wrong claims openly, including in commit
  messages. Never report CI green without reading the result.


## 3. Product in one screen

Open-source team chat: a cheaper Slack you can also host yourself. Channels,
threads, DMs, reactions, files, search, one activity inbox, huddles (voice and
screen share, no camera yet), collaborative docs, saved messages with reminders,
scheduled messages, and an AI assistant with real (confirmed) write authority,
reachable by Claude over MCP. Hosted plans Free / Pro $4 (₹349) / Business $8
(₹699) per person per month, 20% off yearly (`packages/shared/src/plans.ts`);
self-hosted is free with every limit off. Paid plans are not on sale and no plan
limit is enforced yet, so since Dec 24 the public pages show Pro and Business
only as planned prices, offer Free alone, and do not mention workflows.

Positioning: *team chat, without the Slack bill.* Apache-2.0, private repo
until launch (to be renamed `devag7/stoop`). Owner: devag7 (Dev Agarwalla, IST
timezone). His other product, Jantahr (`jantahr.devshipit.com`, AGPL), is the
model for billing, the landing page and the Android app; port patterns, not
code, unless the file's git authors are all the owner.

Non-negotiables (PROJECT.md §2): TypeScript end to end · **four containers** (app,
Postgres+pgvector, GoTrue, MinIO; Valkey optional since Oct 28) — a fifth required container gets redesigned ·
clean copyright · the AI never invents data · the agent runs as the user · one
command to install.

**Clean-room rule.** `kan` and `plane` (AGPL) and Huly `platform` (EPL) are design
reference only, kept outside this tree (`~/Documents/Kan-ban/`). Never copy code,
schema DDL, or "rewritten" derivatives; never put an identifier traceable to them
in this repo. CI has a provenance-guard grep job and a license job that rejects
GPL/AGPL/SSPL (LGPL `sharp`/libvips is a documented exception in `NOTICE`).


## 9. History

| when | what |
|---|---|
| Aug 31 | Graphed the reference repos, wrote PROJECT.md, chose Apache-2.0, scaffolded |
| Aug 31–Sep 2 | Phase 1: schema (49 tables), choke point, auth, board/list/table, real RLS, install.sh, release pipeline |
| Sep 2–3 | Phase 2: realtime, ordering, gateway, collaborative docs, inbox, calendar/timeline (113–162 ms two-browser) |
| Sep 3 | Phase 3: shell, channels, messages, message→task, one thread model, search, ⌘K, DMs, reactions, files |
| Sep 3–5 | Phase 4: approvals, tool registry, BYO keys, adapters, agent loop, embeddings, assistant UI, MCP stdio, scheduled agents, automations, rate limits, security audit |
| Sep 9–11 | Ship-readiness: spend caps, authz matrix, perf indexes, npm publish, Tier A routers, Helm, huddles, Slack-parity chat, invitations, task editing, settings pages |
| Sep 11–12 | Figma Aubergine redesign, notifications, Work redesign, file previews, floating huddle, formatting, profile/sign-out/avatars, SETUP.md, dev-env fixes, AWS runbook |
| Sep 14 | Demo on localhost |
| Sep 20–21 | Mac work: audit, feature folders, Slack features (message menu, reminders, scheduled messages, slash commands, search modifiers, Threads page), free hosting guide |
| Oct 25–26 | Cloud: `apps/edge` Worker, tickets, `harden.sql`, plans, billing and mail packages; the pivot to Stoop approved |
| Oct 26–27 | Phase 0 merge; Phase 1 (task management removed, fresh baseline, chat seed, rename); design system and chat polish; landing and legal pages; SEO/GEO/AEO; analytics; PR #1 merged to `main` |
| Oct 28 | Phase 1e docs merged (PR #2) |
| Oct 28–30 | Phase 2: Valkey optional, GoTrue sign-in, first-owner setup link, email (invitations, sign-in links, reset, address change), better-auth removed; PR #3 merged to `main`; release image fixed (it had not started since Oct 27) |
| Oct 30 – Nov 18 | Phase 3: `server-core`, pooler + Postgres limits, edge tickets, internal endpoints and job clock, the API inside Next, the browser on the edge, the whole e2e suite in hosted mode (it found a ticket-after-sign-out hole, a pool deadlock, unsent scheduled messages, and changes lost while subscribing); `stoop.devshipit.com` attached in Vercel |
| Nov 19 – Dec 2 | First deploy: Supabase (Postgres 17), R2, the edge Worker, Vercel, the domain; `hosted-setup.mjs`; live on `stoop.devshipit.com`, verified in a browser; fixes found live (PRs #7, #8 and after) |

## 10. Open items

- Not built: MCP over streamable HTTP + OAuth 2.1 (needed for claude.ai
  connectors), REST/OpenAPI facade, model picker (one default per provider),
  docs site, demo video, Slack importer (parked), camera video in huddles.
- UI gaps: Office file previews (need a converter); huddle ends when you leave
  the channel. Slack features still missing: custom sidebar sections, "also
  send to channel", scheduling into threads, `/remind` free text, per-thread
  unread, custom emoji.
- Launch-day items (owner): GA4 property "Stoop" and its `G-` ID; repo rename
  `sprintwire` → `stoop` (install command and `SAME_AS` in `lib/json-ld.ts`
  expect it); postal address for `POSTAL_ADDRESS` in `lib/marketing.ts`
  (Razorpay asks); legal review of the terms/privacy/refund pages; run
  `scripts/hosted-setup.mjs` (see §1); re-add Jantahr's two Razorpay
  secrets in Vercel as Sensitive.
- Unverified: huddles with real microphones across two machines, semantic search
  with a real embeddings key, document backlinks with real data.
- Decisions waiting on the owner: whether the PR attribution footer is wanted.
- Owner's chores: run the AWS or
  Oracle deploy, upload `project-structure-conventions.skill`, re-test `install.sh`
  on fresh Ubuntu/Debian/macOS, bump GitHub Actions off Node 20 when v5 tags exist.
- `session.activeWorkspaceId` is never written.
