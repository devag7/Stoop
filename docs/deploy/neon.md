# Running Stoop's database on Neon

The hosted guide ([`hosted.md`](hosted.md)) puts the database on Supabase. Neon works as a drop-in replacement for that
one piece: Stoop talks to Postgres only through `DATABASE_URL`, its row-level security uses its own settings
(`stoop.workspace_id`, `stoop.user_id`), not Supabase's `auth` schema, and every extension it needs (`vector`,
`pg_trgm`, `pgcrypto`, `unaccent`, `btree_gin`) is available on Neon. Sign-in stays on the Supabase-style sign-in
server described in `hosted.md`; only the database moves.

## What was checked (23 Dec 2026)

Migrations and the `@stoop/db` test suite were run against Postgres 16 set up the way Neon sets up its default role:
`neondb_owner` is not a superuser but has `CREATEDB`, `CREATEROLE`, `BYPASSRLS` and `REPLICATION`, and can create the
extensions above.

- All 14 migrations apply as `neondb_owner`.
- 52 tests pass, run twice in a row; the 11 that need a running sign-in server were skipped.
- `infra/supabase/harden.sql` is not needed: Neon has no Data API and no `anon` or `authenticated` roles to lock down.
- The RLS test now grants itself the throwaway roles it creates before it drops them. Without that, a role with
  `CREATEROLE` but no superuser cannot `REASSIGN OWNED` or `DROP OWNED` them (Postgres 16 rules), so the test failed on
  Neon-style roles while passing on a superuser.

Not yet checked: a real Neon project. The sandbox this was tested in cannot reach Neon. Run steps 1 to 4 below on a
branch first.

## Region and cost

- Neon has no India region. Use **Singapore (`aws-ap-southeast-1`)**, the nearest.
- The Worker's ticker (`* * * * *` in `apps/edge/wrangler.jsonc`) asks the app for due work every minute, and each
  ask queries the database. Neon suspends an idle compute after 5 minutes, so Stoop's compute never suspends: it runs
  around the clock.
- At the smallest size (0.25 CU) that is about 182 CU-hours a month: about **$19 a month** on the Launch plan
  ($0.106 per CU-hour), plus storage at $0.35 per GB-month. Allow autoscaling up to 1 or 2 CU so busy moments get
  more without paying for it all day.
- Neon's public Free plan (100 CU-hours per project) is not enough for a compute that never sleeps. An account
  moved to Neon's larger Free plan (500 CU-hours, 1 GB storage, 5 GB data out a month per project) fits: about
  182 of the 500 hours go to the always-on 0.25 CU, the rest covers busy spells and preview branches. If a
  project runs out of hours or data out, Neon suspends its compute until the next month, so watch usage.

## Before you move: keep Supabase awake

Sign-in stays on Supabase. Today the minute ticker and the daily keep-awake call both query the Supabase
database, which is what stops a free Supabase project pausing after 7 quiet days. Once `DATABASE_URL` points at
Neon, neither touches Supabase any more. Before step 6, make the daily keep-awake call also run a small query
against Supabase (or move Supabase to a paid plan), or sign-in stops working after a quiet week.

Latency: Supabase's Stoop project is in Mumbai; Neon's nearest region is Singapore, so each query from India
takes longer after the move.

## Cutover

1. **Create the project.** Neon console: new project `stoop`, Postgres 17, region Singapore. Under the compute's
   settings set autoscaling to 0.25 to 2 CU. Under Billing set a spending notification.
2. **Copy two addresses** from *Connect*: the pooled one (host contains `-pooler`) for the app, and the direct one
   for migrations. Both end in `?sslmode=require`.
3. **Migrate** an empty database:
   ```bash
   DATABASE_URL="$NEON_DIRECT_URL" node packages/db/dist/migrate.js
   ```
   Skip `harden.sql`.
4. **Test on a branch.** In Neon, make a branch `preview`. Point a Vercel preview deployment at its pooled address
   with `DATABASE_POOL_MODE=transaction`, sign in, send messages, run an agent, and check the minute ticker works.
5. **Move the data** (only when there is real data to move). Put the app in maintenance, then:
   ```bash
   pg_dump --no-owner --no-privileges --data-only --exclude-schema=auth \
     "$SUPABASE_SESSION_URL" > stoop-data.sql
   psql "$NEON_DIRECT_URL" -v ON_ERROR_STOP=1 -f stoop-data.sql
   ```
   Compare row counts of `users`, `workspaces`, `channels` and `messages` on both sides.
6. **Switch** the Vercel production `DATABASE_URL` to Neon's pooled address and `MIGRATION_DATABASE_URL` (GitHub
   secret) to the direct one. Redeploy. Keep the Supabase project untouched for at least two weeks.

## Rollback

- Before step 6, nothing to roll back: production never pointed at Neon.
- After step 6: set Vercel's `DATABASE_URL` and the `MIGRATION_DATABASE_URL` secret back to Supabase and redeploy.
  Anything written on Neon after the switch is not on Supabase. Copy it back with the same `pg_dump` command in the
  other direction, limited to rows newer than the switch time, before going live again.

## When the credits end

Neon's credits pay for paid-plan usage only. When they run out or expire, the card on file is charged. A month before
that, choose one: keep paying (about $19 to $40 a month at Stoop's size), or move back to Supabase with the rollback
steps above.
