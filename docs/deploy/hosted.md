# Running Stoop on Cloudflare, Vercel and Supabase

This is the "hosted" way to run Stoop: no server of your own, free tiers
only. Every feature works — chat, live updates, huddles, documents edited
together, the assistant, scheduled agents, reminders and Send later.

If you would rather run it on one machine you control, use the Docker install
in [`infra/README.md`](../../infra/README.md) or [`DEPLOY-AWS.md`](../../DEPLOY-AWS.md)
instead. Both are simpler. This guide exists because a server costs money and
these three services, used together, do not.

> **Status (Nov 2026).** Everything here is built and tested together: CI runs
> the whole end-to-end suite against this shape on every pull request ("End to
> end (hosted)": the app as `next start` with the API inside it, Postgres
> behind a transaction pooler, a Supabase-style sign-in server, and the Worker
> in `wrangler dev`). It has not yet been run against a real Supabase project,
> real R2 and Vercel's own servers; the first deploy does that.
>
> Addresses below are ours: the app at `stoop.devshipit.com`, the Worker at
> `stoop-rt.devshipit.com`. Use your own domain in their place.

---

## How it fits together

| What | Where | Why there |
|---|---|---|
| The web app and its API | **Vercel**, at `stoop.devshipit.com` | Serves pages and answers requests. Nothing there lives longer than one request. |
| Live updates, presence, typing, huddle calls, documents edited together, the scheduler's clock | **Cloudflare Worker** (`apps/edge`), at `stoop-rt.devshipit.com` | These need connections that stay open. Cloudflare's Durable Objects hold them cheaply. |
| The database | **Supabase** (Postgres 17 + pgvector) | Same database as self-host, same security rules. |
| Uploaded files | **Cloudflare R2** | 10 GB free and no charge for downloads. |
| Sign-up and invitation emails | **Resend** | 100 emails a day free. |

The Worker never reads the database. When it needs to know whether someone may
see a channel, or to load and save a document, it asks the app, and the app
checks it the same way it checks everything else. The two talk over signed
requests that nobody else can forge.

**Keeping Supabase awake.** A free Supabase project pauses after a week without
activity (Stoop's did on 30 November). The Worker has a second cron, daily at
03:17 UTC, that asks the app to run one small query (`select 1 from users limit 1`,
`POST /api/internal/keep-awake`, signed like the others). The Worker still never
reads the database itself, and no new secret is needed. The every-minute ticker
also touches the database while the app is deployed; the daily call is the
guarantee for a quiet stretch. Deploy it with the Worker (`wrangler deploy`).

## What "free" costs you

Read this before you start. These are the catches.

- **Vercel's free plan is for personal, non-commercial use.** If Stoop is
  used by a business, Vercel's terms need its Pro plan ($20/month).
- **Supabase's free database is 500 MB, and the project pauses after 7 days with
  no activity.** The scheduler's clock asks the app for due work at least once
  a minute, and each ask queries the database, so a deployed Stoop keeps it
  awake by itself. There are no downloadable backups on the free plan (see
  [Backups](#backups)).
- **Cloudflare's free plan allows 100,000 Worker requests a day.** Each open tab
  sends a heartbeat every 10 seconds, and 20 of those count as one request. A
  small team is far inside the limit.
- **Huddles on strict networks.** Calls connect directly between browsers. On
  most networks that just works. Behind some office firewalls it needs a relay
  (Cloudflare TURN), which costs about $0.05 per GB of call traffic. It is off
  unless you turn it on.
- **Resend allows 100 emails a day** and needs your domain verified.

Moving to paid plans later needs no change to Stoop, only to the plans.

## What you need

- A domain on Cloudflare (yours already is).
- Free accounts at [Cloudflare](https://dash.cloudflare.com),
  [Vercel](https://vercel.com), [Supabase](https://supabase.com) and
  [Resend](https://resend.com).
- On your computer: Node 22, pnpm 10, and this repository.

## The short way: one script

Once the database is migrated and hardened (step 2), the bucket exists with its
CORS rule (step 3), and the Worker has been deployed once (step 4), a single
script does the rest of steps 4–6 from your computer:

```bash
pnpm install && pnpm --filter @stoop/realtime build
node scripts/hosted-setup.mjs --dry-run   # shows what it would do
node scripts/hosted-setup.mjs
```

It asks for five things only a dashboard has (the session pooler string, a
Supabase access token, the R2 token's two halves, a Resend API key), makes
every other secret itself, and sends each straight to where it belongs:

- the app role's password, to the database;
- the Supabase secret key (read through the Management API) and the Auth
  settings: Site URL, redirect URLs, SMTP through Resend, one-hour links, the
  five email templates;
- the nine sensitive Vercel settings;
- the Worker's `EDGE_INTERNAL_KEY`, and a redeploy with the new public key.

Nothing is printed or written to disk. Running it again replaces every value,
so everything stays in agreement. The project, account and domain it targets
are constants at the top of the script; change them for another install.

The steps below are the same thing by hand.

## Step 1 — make your keys

On your own computer, from the repository:

```bash
pnpm install
pnpm --filter @stoop/realtime build
pnpm --filter @stoop/edge keys
```

It prints three values and says where each one goes. Keep the window open for
the next steps; nothing is saved to disk. Also make one more secret the app
needs, the same way as for self-host:

```bash
openssl rand -hex 32   # ENCRYPTION_MASTER_KEY — keep a copy somewhere safe;
                       # without it, saved AI keys cannot be read again
```

And a password for the database role the app uses:

```bash
openssl rand -hex 24   # STOOP_API_PASSWORD
```

## Step 2 — the database (Supabase)

1. Create a project. Pick the region closest to most of your users, and save the
   database password it shows you.
2. **Turn off the Data API**: Project Settings → Data API → disable. Stoop
   does not use it, and it is a door into the database.
3. In **Connect**, copy the **Session pooler** connection string (port 5432).
   Use the session pooler, not the "direct" one: the direct address only works
   over IPv6, which many home networks and GitHub's servers do not have.
4. From your computer, prepare the database, migrate it, and lock it down:

   ```bash
   export SESSION_URL='postgresql://postgres.<ref>:<db-password>@<host>:5432/postgres'

   # The app's own login role and the extensions it needs.
   STOOP_API_PASSWORD='<from step 1>' psql "$SESSION_URL" -f infra/postgres/init.sql

   # Every migration, as the owner.
   pnpm --filter @stoop/db build
   DATABASE_URL="$SESSION_URL" node packages/db/dist/migrate.js

   # Close what Supabase opens by default. Safe to run again; it checks itself.
   psql "$SESSION_URL" -f infra/supabase/harden.sql
   ```

   The last command must end with `Supabase hardening applied and verified.` If
   it stops with an error, something can still reach your data through
   Supabase's API — do not continue until it passes.

5. The app connects as its own locked-down role through the **Transaction
   pooler** (port 6543). Build its address from the one in Connect, swapping the
   user and password:

   ```
   postgresql://stoop_api.<ref>:<STOOP_API_PASSWORD>@<host>:6543/postgres
   ```

## Step 3 — files (Cloudflare R2)

1. Cloudflare dashboard → R2 → **Create bucket**, named `stoop`.
2. Bucket → Settings → **CORS policy**, so browsers can upload straight to it:

   ```json
   [
     {
       "AllowedOrigins": ["https://stoop.devshipit.com"],
       "AllowedMethods": ["GET", "PUT", "HEAD"],
       "AllowedHeaders": ["content-type"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

3. R2 → **Manage API tokens** → create one with *Object Read & Write* on that
   bucket only. Note the access key id, the secret, and your account's S3
   endpoint (`https://<account-id>.r2.cloudflarestorage.com`).

## Step 4 — the live half (Cloudflare Worker)

1. In `apps/edge/wrangler.jsonc`, set:
   - `APP_ORIGIN` and `API_ORIGIN` to `https://stoop.devshipit.com`;
   - `EDGE_TICKET_PUBLIC_KEY` to the public key from step 1;
   - uncomment `routes` and put `stoop-rt.devshipit.com` in it. One level
     under your domain, not `rt.stoop.devshipit.com`: Cloudflare's free
     certificate covers `*.devshipit.com` only. Cloudflare makes its DNS
     record itself, because the domain is in the same account.
2. Deploy it:

   ```bash
   cd apps/edge
   npx wrangler login
   npx wrangler secret put EDGE_INTERNAL_KEY     # paste the value from step 1
   npx wrangler deploy
   ```

   After the first deploy, later ones can run from Git with Cloudflare
   Workers Builds (Worker → Settings → Builds → connect the repository):
   root directory `apps/edge`, build command
   `pnpm -w exec turbo run build --filter=@stoop/edge^...` (the Worker
   bundles `@stoop/realtime` from its built `dist/`, which `wrangler deploy`
   does not rebuild), deploy command `npx wrangler deploy` with one
   `--var NAME:value` per hosted var, and build watch paths `apps/edge/*`,
   `packages/*`, `pnpm-lock.yaml`. Secrets set with `wrangler secret put`
   stay as they are.
3. Check it answers: `https://stoop-rt.devshipit.com/health` should say `ok`.
4. While the Vercel project keeps its login screen (Deployment Protection),
   the Worker cannot reach the app's `/api/internal/*`. Vercel project →
   Settings → Deployment Protection → **Protection Bypass for Automation** →
   create a secret, then give the Worker the same value:
   `npx wrangler secret put VERCEL_PROTECTION_BYPASS`. Delete both once the
   site is public.

Optional, for huddles behind strict firewalls: Cloudflare dashboard → Realtime →
TURN → create a key, put its id in `TURN_KEY_ID` in `wrangler.jsonc`, and run
`npx wrangler secret put TURN_KEY_API_TOKEN`.

## Step 5 — email (Resend) and the sign-in emails

Add `<your-domain>` in Resend and create the DNS records it shows you in
Cloudflare. Create an API key with sending access only. You paste it into
Supabase yourself; it never needs to go anywhere else.

Then, in the Supabase dashboard, under **Authentication**:

1. **Emails → SMTP settings**: turn on custom SMTP. Host `smtp.resend.com`,
   port `465`, user `resend`, password the Resend API key, sender
   `stoop@<your-domain>`, name `Stoop`.
2. **Emails → Templates**: for each one, paste the file from
   `infra/supabase/templates/` and set the subject. The subject is also
   written at the top of each file.

   | Template | File | Subject |
   |---|---|---|
   | Confirm sign up | `confirm-signup.html` | Confirm your Stoop account |
   | Magic link | `magic-link.html` | Your Stoop sign-in link |
   | Reset password | `reset-password.html` | Reset your Stoop password |
   | Change email address | `change-email.html` | Confirm your new email address for Stoop |
   | Invite user | `invite.html` | You have been invited to Stoop |

3. **URL configuration**: Site URL `https://stoop.devshipit.com`, and redirect
   URLs `https://stoop.devshipit.com/**` (add the project's `*.vercel.app`
   address too while you test there). Every email link comes back through
   `/auth/callback`.
5. **Project Settings → JWT keys**: use the asymmetric signing keys (ES256),
   not the legacy shared secret. Stoop checks every sign-in against the
   project's published keys (`/auth/v1/.well-known/jwks.json`) and has no copy
   of a shared secret to check with.
4. **Sign In / Providers → Email**: keep "Confirm email" and "Secure email
   change" on, and set the email OTP expiry to `3600` (an hour, which is what
   the screens tell people).

Self-hosted installs need none of this: their sign-in server sends the same
emails, with the same subjects, through the SMTP settings in `.env`.

## Step 6 — the app (Vercel)

1. Import the repository in Vercel. Root directory `apps/web`; the framework
   is detected as Next.js. Set the **Function Region** to the one nearest your
   Supabase project (Mumbai, `bom1`, beside Supabase's `ap-south-1`): every
   request makes a few database round trips.
2. Add these settings (Project → Settings → Environment Variables,
   Production). The ones marked *secret* are pasted by you and never go
   anywhere else.

   | Setting | Value |
   |---|---|
   | `STOOP_HOSTED` | `true`: the API runs inside the app (`app/api/[...path]`). Without it every `/api/*` answers 404. |
   | `STOOP_EDITION` | `cloud`: the public pages and `robots.txt`, `sitemap.xml`, `llms.txt`. |
   | `APP_URL` | `https://stoop.devshipit.com` |
   | `DATABASE_URL` | *secret.* The transaction-pooler address from step 2.5, ending `?sslmode=require`. |
   | `DATABASE_POOL_MODE` | `transaction` (the pooler cannot keep prepared statements). |
   | `SUPABASE_URL` | `https://<ref>.supabase.co` |
   | `SUPABASE_PUBLISHABLE_KEY` | The project's publishable key (public: the browser uses it). |
   | `SUPABASE_SECRET_KEY` | *secret.* The project's secret key (`sb_secret_…`), for creating accounts from invitations. |
   | `ENCRYPTION_MASTER_KEY` | *secret.* From step 1. Losing it makes saved AI keys unreadable. |
   | `S3_ENDPOINT` | `https://<account-id>.r2.cloudflarestorage.com` |
   | `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | *secret.* The R2 token from step 3. |
   | `S3_BUCKET`, `S3_REGION`, `S3_FORCE_PATH_STYLE` | `stoop`, `auto`, `true` |
   | `EDGE_URL` | `https://stoop-rt.devshipit.com` |
   | `EDGE_INTERNAL_KEY` | *secret.* From step 1, the same value the Worker has. |
   | `EDGE_TICKET_PRIVATE_KEY` | *secret.* From step 1. The Worker has only the public half. |
   | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` | `smtp.resend.com`, `465`, `resend` (invitations the app sends itself) |
   | `SMTP_PASSWORD` | *secret.* The Resend API key from step 5. |
   | `MAIL_FROM_ADDRESS`, `MAIL_FROM_NAME` | `stoop@devshipit.com`, `Stoop` |
   | `GA_MEASUREMENT_ID` | Optional. `G-…`, Google Analytics on the public pages after consent. Public. |

   A missing or wrong setting does not take the site down silently: `/api/*`
   answers "The server is misconfigured" and the function log names the
   setting.
3. Deploy, then check `https://<project>.vercel.app/api/health`: `status`
   `ok`, `database` `ok`, `auth` `hosted`, `realtime` `edge`.
4. Try it on that `vercel.app` address before the domain: sign up (the email
   arrives through Resend), create a workspace, send a message, open it in a
   second browser and watch it arrive, edit a document from both, schedule a
   message two minutes out.
5. **The domain**, the same way as `jantahr.devshipit.com`:
   - Vercel project → Domains → add `stoop.devshipit.com` (already done for
     ours).
   - Cloudflare → `devshipit.com` → DNS → add a **CNAME** record, name
     `stoop`, target the one Vercel shows for it (for ours
     `d07b2c8889bf5150.vercel-dns-017.com`), **proxy off** (grey cloud).
     Vercel issues its own certificate; Cloudflare's proxy in front would get
     in the way of that and of Razorpay's webhooks later.
   - That record is the moment the site is public. Add it only once step 4
     works.

Vercel Web Analytics needs no setting: switch it on in the project's
Analytics tab (the app renders it only on Vercel, on the public pages).

After the first production deploy on the domain, run
`node apps/web/scripts/indexnow-ping.mjs` so Bing and the other IndexNow
engines recrawl, and submit `https://stoop.devshipit.com/sitemap.xml` in
Google Search Console. The `devshipit.com` domain property there already
covers the subdomain.

### Known limits

- A document is saved through the app in one request, and Vercel caps a
  request at 4.5 MB, so about 3 MB of document state. Far beyond normal
  writing; a document full of pasted images would hit it.
- A function runs for at most 300 s (the assistant's longest turn; model calls
  give up after 60 s each).
- Each running copy of the app keeps three database connections. Supabase's
  pooler shares them out; raise `DATABASE_POOL_MAX` only on a paid plan.
- Scheduled messages and reminders go out on time: the app wakes the
  Worker's clock when one is scheduled. Scheduled agents wait for the next
  once-a-minute check.

## Keeping it running

### Database changes after the first deploy

Merging a pull request that changes the database applies it for you: the
**Migrate** workflow (`.github/workflows/migrate.yml`) runs on `main` whenever
`packages/db/drizzle/` or `infra/supabase/harden.sql` changes. It takes a
snapshot (kept 14 days as a workflow artifact, only while the repository is
private), runs every new migration, then `harden.sql`. GitHub emails you if it
fails; nothing is half-applied, because the runner holds a lock and skips
what is already done, so re-running it from the Actions tab is safe.

It needs one secret, set once from your computer. It prompts for the value
and shows nothing:

```bash
gh secret set MIGRATION_DATABASE_URL --repo devag7/Stoop
# paste: postgresql://postgres.<ref>:<db-password>@<host>:5432/postgres?sslmode=require
```

That is the **session** pooler address from step 2 (port 5432, user
`postgres.<ref>`), not the app's transaction pooler one. Until it exists the
workflow ends at once with a note and changes nothing.

Migrations must be **additive**. Vercel builds the same merge at the same
time, so for a minute old code can meet the new schema. Add tables, columns
and indexes freely; drop or rename something only in a later pull request,
once no running code reads it.

### Knowing when it is down

Nothing here watches the site for you. A free [UptimeRobot](https://uptimerobot.com)
account does, every 5 minutes, and emails you:

1. Sign up, then **Add New Monitor**.
2. Type **Keyword**, URL `https://stoop.devshipit.com/api/health`, keyword
   `"status":"ok"`, alert when the keyword does **not** exist. A plain
   up/down check would miss "degraded" (storage or mail down while the page
   still answers).
3. A second monitor, type **HTTP(s)**, URL `https://stoop-rt.devshipit.com/health`
   (the live half).
4. Interval 5 minutes, alert contact: your email.

### Backups

There are none by default: Supabase's free plan keeps no backup you can
download. Take one whenever you want with the session pooler address:

```bash
pg_dump "$SESSION_URL" --format=custom --no-owner --no-privileges \
  --schema=public --schema=auth --file="stoop-$(date +%F).dump"
```

(`pg_dump` 17 or newer, to match the server.) Supabase's Pro plan ($25/month)
adds daily backups.

## When something is wrong

- **`/health` on `stoop-rt.` does not answer**: the route in `wrangler.jsonc`
  is not set, or the domain is not on Cloudflare.
- **Every `/api/*` is 404**: `STOOP_HOSTED=true` is missing on Vercel.
- **Scheduled messages never send, live updates never arrive** while the
  project has its login screen: the Worker needs `VERCEL_PROTECTION_BYPASS`
  (step 4.4).
- **Nobody can sign in, though Supabase says they did**: the project still
  signs with the legacy shared secret (step 5.5).
- **Live updates never arrive but pages work**: `EDGE_INTERNAL_KEY` differs
  between Vercel and Cloudflare. They must be the same value.
- **Sockets close straight away with code 4401**: `EDGE_TICKET_PUBLIC_KEY` on
  Cloudflare does not belong to `EDGE_TICKET_PRIVATE_KEY` on Vercel. Run step 1
  again and update both.
- **Uploads fail in the browser**: the R2 CORS policy does not name your app's
  exact address, including `https://`.
- **`harden.sql` stops with an error**: it found something Supabase's API can
  still reach. The message names it. Re-run it after fixing; it is safe to repeat.
