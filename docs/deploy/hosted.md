# Running Stoop on Cloudflare, Vercel and Supabase

This is the "hosted" way to run Stoop: no server of your own, free tiers
only. Every feature works — chat, live updates, huddles, documents edited
together, the assistant, scheduled agents, reminders and Send later.

If you would rather run it on one machine you control, use the Docker install
in [`infra/README.md`](../../infra/README.md) or [`DEPLOY-AWS.md`](../../DEPLOY-AWS.md)
instead. Both are simpler. This guide exists because a server costs money and
these three services, used together, do not.

> **Status.** The Cloudflare half (`apps/edge`) and the database steps below are
> built and tested. The app half — running the API on Vercel — is the next piece
> of work; steps that depend on it are marked **(coming)**. Do not point real
> users at this until those are done.

---

## How it fits together

| What | Where | Why there |
|---|---|---|
| The web app and its API | **Vercel**, at `app.<your-domain>` | Serves pages and answers requests. Nothing there lives longer than one request. |
| Live updates, presence, typing, huddle calls, documents edited together, the scheduler's clock | **Cloudflare Worker** (`apps/edge`), at `rt.<your-domain>` | These need connections that stay open. Cloudflare's Durable Objects hold them cheaply. |
| The database | **Supabase** (Postgres 17 + pgvector) | Same database as self-host, same security rules. |
| Uploaded files | **Cloudflare R2** | 10 GB free and no charge for downloads. |
| Sign-up and invitation emails | **Resend** | 100 emails a day free. |

The Worker never reads the database. When it needs to know whether someone may
see a channel, or to load and save a document, it asks the app, and the app
checks it the same way it checks everything else. The two talk over signed
requests that nobody else can forge.

## What "free" costs you

Read this before you start. These are the catches.

- **Vercel's free plan is for personal, non-commercial use.** If Stoop is
  used by a business, Vercel's terms need its Pro plan ($20/month).
- **Supabase's free database is 500 MB, and the project pauses after 7 days with
  no activity.** The scheduler's clock talks to it every minute, which should
  keep it awake; check the dashboard in the first week. There are no
  downloadable backups on the free plan, so the deploy workflow takes its own
  (coming).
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
       "AllowedOrigins": ["https://app.<your-domain>"],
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
   - `APP_ORIGIN` and `API_ORIGIN` to `https://app.<your-domain>`;
   - `EDGE_TICKET_PUBLIC_KEY` to the public key from step 1;
   - uncomment `routes` and put `rt.<your-domain>` in it.
2. Deploy it:

   ```bash
   cd apps/edge
   npx wrangler login
   npx wrangler secret put EDGE_INTERNAL_KEY     # paste the value from step 1
   npx wrangler deploy
   ```

3. Check it answers: `https://rt.<your-domain>/health` should say `ok`.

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

3. **URL configuration**: Site URL `https://<your-domain>`, and redirect URLs
   `https://<your-domain>/**`. Every email link comes back through
   `/auth/callback`.
4. **Sign In / Providers → Email**: keep "Confirm email" and "Secure email
   change" on, and set the email OTP expiry to `3600` (an hour, which is what
   the screens tell people).

Self-hosted installs need none of this: their sign-in server sends the same
emails, with the same subjects, through the SMTP settings in `.env`.

## Step 6 — the app (Vercel) **(coming)**

This step lands with the hosted-mode server changes. It will be: import the
repository, set the root directory to `apps/web`, add the settings listed here,
and point `stoop.devshipit.com` at Vercel with a DNS-only (grey cloud) record in
Cloudflare, as Vercel recommends.

One setting already exists: `STOOP_EDITION=cloud`. It turns on the public pages
(landing page at `/`, pricing, self-host, contact, and the terms, privacy,
refund and delivery pages Razorpay checks before issuing live keys) and the
`robots.txt`, `sitemap.xml` and `llms.txt` that go with them. Without it the
app behaves as a self-hosted install: `/` goes straight to sign-in and the
public pages are not found.

Two more, for measuring visits to those public pages only (`lib/analytics.ts`):

- `GA_MEASUREMENT_ID=G-…`: Google Analytics 4, loaded only after a visitor
  clicks Allow in the cookie banner. Unset means no Google Analytics and no
  banner. The ID is public; it is not a secret.
- Vercel Web Analytics needs no variable. Switch it on in the Vercel project
  (Analytics tab); the app renders it only when `VERCEL=1`, which Vercel sets.

After the first production deploy, run `node apps/web/scripts/indexnow-ping.mjs`
so Bing and the other IndexNow engines recrawl, and submit
`https://stoop.devshipit.com/sitemap.xml` in Google Search Console. The
`devshipit.com` domain property there already covers the subdomain.

## Still to come

Tracked in the plan, in this order:

1. **Hosted mode in the app** — the API on Vercel, the `/api/internal/*`
   endpoints the Worker calls, tickets for sockets and documents, the scheduler
   pass behind the Worker's clock, and database settings for Supabase's pooler.
2. **A deploy workflow** — migrations, hardening, Worker and app in order, plus a
   nightly database backup to R2.
3. **An end-to-end run of the whole suite in hosted mode**, in CI.

## When something is wrong

- **`/health` on `rt.` does not answer**: the route in `wrangler.jsonc` is not
  set, or the domain is not on Cloudflare.
- **Live updates never arrive but pages work**: `EDGE_INTERNAL_KEY` differs
  between Vercel and Cloudflare. They must be the same value.
- **Sockets close straight away with code 4401**: `EDGE_TICKET_PUBLIC_KEY` on
  Cloudflare does not belong to `EDGE_TICKET_PRIVATE_KEY` on Vercel. Run step 1
  again and update both.
- **Uploads fail in the browser**: the R2 CORS policy does not name your app's
  exact address, including `https://`.
- **`harden.sql` stops with an error**: it found something Supabase's API can
  still reach. The message names it. Re-run it after fixing; it is safe to repeat.
