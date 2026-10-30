# Stoop — Setup and What It Does

Plain language. No jargon. Read the part you need.

- **[Part 1 — What this app can do](#part-1--what-this-app-can-do)** (every feature, small ones included)
- **[Part 2 — Run it on your own computer](#part-2--run-it-on-your-own-computer)**
- **[Part 3 — Let other people on your wifi use it](#part-3--let-other-people-on-your-wifi-use-it)**
- **[Part 4 — Put it on AWS](#part-4--put-it-on-aws)**
- **[Part 5 — Every setting explained](#part-5--every-setting-explained)**
- **[Part 6 — When something breaks](#part-6--when-something-breaks)**

---

## Part 1 — What this app can do

Stoop is team chat you can run yourself — an open-source alternative to Slack.
Channels, direct messages, threads, voice huddles, shared documents, and an AI
assistant that can read and write in your workspace (with your approval).

### Chat

- **Channels** (public or private) and **direct messages** with one or many people.
- **Every new workspace starts with #general**, and people who accept an
  invitation are added to the workspace's default channels.
- **Threads** — replies in a side panel; a **Threads** page lists yours.
- **Formatting** — bold, italic, strikethrough, inline code, code blocks,
  quotes, bulleted and numbered lists, and links, with a toolbar and ⌘B / ⌘I.
- **Emoji reactions**, showing who reacted.
- **Mentions** — a person or a team. Mentioned people get it in their inbox.
- **Files** — drag and drop onto the message box, paste a screenshot, or pick a
  file. Images, video and audio play inline; PDFs, text, code, CSV, JSON and
  Markdown open in a viewer; anything else can be downloaded. You can rename or
  remove a file you posted.
- **Message menu** (the ⋮ on hover): mark unread, remind me about this, copy
  link, pin to channel, edit, delete.
- **Pin** messages to a channel for everyone, or **Save for later** to your own
  private **Saved** page.
- **Reminders** on any message come back to your inbox at the time you picked.
- **Send later** schedules a message. Drafts survive closing the tab; **Drafts &
  scheduled** lists both.
- **Edit or delete** your own messages. Nobody can edit someone else's message,
  owners included.
- **Unread markers** and a "New" divider. **Star** channels to keep them on top.
- **Channel links** pinned to the top of a channel (titles only — no previews).
- **Per-channel notifications** — everything, mentions only, or nothing.
- **Slash commands**: `/status`, `/dnd`, `/shrug`, `/topic`, `/mute`, `/unmute`, `/leave`.

### Huddles (voice calls)

- **Live audio in any channel**, started from the headphones button in the
  channel header.
- **Screen sharing**, with a full-screen view.
- **A floating window** you can collapse. **Mute**, and see who is talking or sharing.
- Audio goes **browser to browser** — it never passes through the server.

### Documents

- **Collaborative editing** — two people typing at once, with live cursors.
- Documents are **not created in the app yet**. Today they arrive through the
  API (the assistant, or Claude over MCP). A "new document" button is coming.

### Notifications and your inbox

- **Activity** — one inbox for mentions, replies, reactions, direct messages,
  invitations and reminders, with tabs to filter them.
- **Toast pop-ups** in the app, and **desktop notifications** when the tab is in
  the background (you opt in).
- **Do not disturb** — pause for 30 minutes, 1 hour, 2 hours, or until tomorrow.
  Nothing is lost; it waits in your inbox.
- **A status** with an emoji and an optional expiry ("In a meeting", until 3pm).

### You and your workspace

- **Your profile** — full name, display name, timezone, and a profile picture,
  plus your email address and password (both ask for your current password).
- **Signing in** with a password, or (when the install sends email) with a
  one-time link emailed to you. **Forgot password?** on the sign-in page sends
  a reset link.
- **Sign out**, from the menu under your avatar.
- **Workspace logo**, name, description and timezone.
- **People** — invite someone by email (or with a link to pass on when the
  install has no email), set roles (owner, admin, member, guest), remove people.
- **Teams** — named groups you can mention.
- **Multiple workspaces**, with a switcher.
- **Light and dark theme.** **Search** across messages, channels and documents. Narrow it with
  `from:@name`, `in:#channel`, `has:link`, `has:file`, `before:2026-10-01`,
  `after:2026-10-01`.
- **Command palette** (⌘K) to jump anywhere; **keyboard shortcuts** (⌘/ shows them).

### AI (optional — off until you add a key)

Everything lives under **Agents** in the left rail.

- **An assistant** that can actually do things in your workspace: read and
  search conversations, post and reply, react, pin.
- **Your own API key** (Anthropic, Google, OpenAI-compatible, or Ollama running
  locally), added under **Providers and keys**. Keys are encrypted in the
  database, and you can set a monthly spending cap.
- **It asks before it writes.** Every change is proposed and waits for your approval.
- **Scheduled agents** — run a prompt on a schedule.
- **Claude Desktop / Claude Code** can connect over MCP with an API token
  (made on the same page). It comes with ready-made prompts: catch up, channel
  digest, find a decision, draft a reply.

### Safety

Each workspace's data is walled off by row-level security in the database; AI
keys are encrypted with a master key you hold; sign-in is rate-limited; every
AI turn leaves an audit record.

### Not here yet

These are planned, **not available today**: paid plans on the hosted
version, creating documents in the app, and an Android app.

**One app, two editions.** Self-hosted (the default), the home page goes
straight to sign-in. `STOOP_EDITION=cloud` turns on the landing, pricing and
legal pages that only the hosted service at stoop.devshipit.com needs.

---

## Part 2 — Run it on your own computer

### The easy way (Docker) — recommended

You need **Docker Desktop** installed and running.

```bash
curl -fsSL https://raw.githubusercontent.com/devag7/stoop/main/infra/install.sh | bash
```

> **Until launch this one-liner cannot work**: the code and the app image are
> private, so there is nothing public to download. Until then, run the
> installer from your own copy of the code — `bash infra/install.sh` — which
> uses the files next to it instead of downloading them. Docker still has to
> pull the private app image, so log in to the registry first (see
> [`docs/deploy/aws.md`](docs/deploy/aws.md), Step 5).

This starts four containers (the app, PostgreSQL, the sign-in server, MinIO), generates all
passwords for you, and prints the address when it is ready — normally
`https://localhost:8443`.

Your browser will warn about the certificate the first time. That is expected:
the certificate is self-signed because nobody else issued it. Click through it.

**Making the first account.** The installer ends by printing a setup link,
`https://…/setup?token=…`. Open it, enter your name, email and a password, and
you are the owner: no email needs to be sent for this. The link works only
until the first account exists. Lost it? From the install folder:

```bash
cd ~/stoop
docker compose logs app | grep setup
```

You are then asked to create your workspace. Everyone after you joins **by
invitation** (People → Invite people): they open the link, create their
account there, and are in. With email set up, Stoop sends them the link;
without it, you copy the link from the screen and send it yourself. No email
is needed for that either.

**Email is optional.** Set it up if you want people to sign up on their own,
reset a forgotten password themselves, sign in with an emailed link, change
their address, and get invitations in their inbox. In `~/stoop/.env`:

```bash
SMTP_HOST=smtp.resend.com        # any SMTP service works; Resend has a free tier
SMTP_PORT=465
SMTP_USER=resend
SMTP_PASSWORD=your-api-key
MAIL_FROM_ADDRESS=stoop@yourdomain.com
```

Then `docker compose up -d`. Without it, sign-up stays off and the sign-up page
tells visitors to ask for an invitation.

**Everyday commands**, run inside the install folder (`~/stoop`):

```bash
docker compose ps                 # what is running
docker compose logs -f app        # watch the app's logs
docker compose restart app        # restart just the app
docker compose down               # stop everything
docker compose up -d              # start it again
./backup.sh                       # make a backup
```

### The developer way (source code)

Use this if you want to change the code.

**You need:** Node 22 or newer, pnpm 10 or newer, and Docker (for the database).

**Step 1 — install the packages**

```bash
pnpm install
```

**Step 2 — give the containers their passwords**

The compose files refuse to start without these, on purpose — even the ones for
the app, which you are not about to start. Copy the example:

```bash
cp infra/.env.example infra/.env
```

Then edit `infra/.env` and fill in these values. For each password,
`openssl rand -hex 16` gives you one:

```bash
POSTGRES_PASSWORD=...
STOOP_API_PASSWORD=...
AUTH_DB_PASSWORD=...
MINIO_ROOT_USER=stoop
MINIO_ROOT_PASSWORD=...          # at least 8 characters
AUTH_JWT_SECRET=...              # openssl rand -hex 32
ENCRYPTION_MASTER_KEY=...        # openssl rand -hex 32
APP_URL=http://localhost:3001    # the address you will open; the sign-in server needs it too
```

**Step 3 — start the database, file storage and sign-in**

The dev compose file is an *overlay* on the main one, so both are passed. Name
the services explicitly — without the names it also starts the whole app
in a container on port 3000, which then fights the `pnpm dev` you are about to
run.

```bash
cd infra
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d postgres minio auth mailpit
cd ..
```

That gives you PostgreSQL on 5432, MinIO on 9000 (its console is on 9001), the
sign-in server on 9999, and Mailpit, which catches every email instead of
sending it: open **http://localhost:8025** to read sign-up confirmations and
invitations.
Valkey is not needed: one app process keeps presence and live updates in its
own memory. If one of those ports is already taken on your machine,
change `DEV_POSTGRES_PORT`, `DEV_MINIO_PORT` or
`DEV_MINIO_CONSOLE_PORT` in `infra/.env`, and use the new number in Step 4.

**Step 4 — create a `.env` file in the project root**

This is the one the app reads when you run it from source. Use the same
passwords you just put in `infra/.env`:

```bash
DATABASE_URL=postgres://stoop:YOUR_POSTGRES_PASSWORD@127.0.0.1:5432/stoop
APP_URL=http://localhost:3001
AUTH_JWT_SECRET=YOUR_AUTH_JWT_SECRET
AUTH_INTERNAL_URL=http://127.0.0.1:9999
ENCRYPTION_MASTER_KEY=YOUR_ENCRYPTION_MASTER_KEY
S3_ENDPOINT=http://127.0.0.1:9000
S3_ACCESS_KEY_ID=YOUR_MINIO_ROOT_USER
S3_SECRET_ACCESS_KEY=YOUR_MINIO_ROOT_PASSWORD
S3_BUCKET=stoop
S3_FORCE_PATH_STYLE=true
SIGNUP_ENABLED=true
STOOP_API_ORIGIN=http://localhost:3000
SMTP_HOST=127.0.0.1
SMTP_PORT=1025
MAIL_FROM_ADDRESS=stoop@localhost
```

The three `SMTP_` and `MAIL_` lines send the app's own email (invitations)
to Mailpit too. Leave them out and inviting gives you a link to copy instead.

`STOOP_API_ORIGIN` is what lets the web app (port 3001) reach the API
(port 3000) while they are two processes. Without it, sign-in, file uploads and
profile pictures all fail with a 404.

`AUTH_JWT_SECRET` must be the same value as in `infra/.env`, and `APP_URL` the
same address in both files: the sign-in server issues tokens for
`APP_URL/auth/v1`, and the app refuses any token issued for another address.

Want to see the hosted version's landing and pricing pages? Add
`STOOP_EDITION=cloud`. Leave it out and the home page goes straight to sign-in.

**Step 5 — build the packages and create the tables**

```bash
pnpm build
set -a; . ./.env; set +a
pnpm db:migrate
```

`pnpm build` first because the seed below runs compiled JavaScript — without it
you get "cannot find dist/seed.js". The middle line loads your `.env` into this
terminal: the migration and seed commands do not read the file on their own and
stop with "DATABASE_URL is not set" without it.

**Step 6 — add sample data (optional but useful)**

```bash
pnpm --filter @stoop/db seed
```

This creates a workspace called **Acme Product** with three channels
(#general, #random, #design) and a few days of conversation in them, a reply
thread, reactions, and a direct message — plus two accounts to try things with:

| Email | Password | Role |
| --- | --- | --- |
| `dev@stoop.local` | `stoop-dev-pass` | Owner |
| `ada@stoop.local` | `stoop-dev-pass` | Member |

These two are already confirmed, so you can sign in straight away. The seed
creates them in the sign-in server, which must be running (Step 3), and reads
`AUTH_INTERNAL_URL` and `AUTH_JWT_SECRET` from your `.env`. Running it again is
safe, and resets both passwords. It refuses to run in production.

**Step 7 — start it**

```bash
pnpm dev
```

The two that matter: the **API on port 3000** and the **web app on port 3001**.
Open **http://localhost:3001**. (A third one also starts — the Cloudflare piece
of the hosted version, `wrangler dev`. You do not need it; ignore its output.)

The API reads the `.env` you wrote. Anything already set in your shell wins
over the file, so exporting a variable for one run still works.

**Step 8 — a five-minute tour**

Sign in as `dev@stoop.local`, and as `ada@stoop.local` in a private window.

1. Open **#general** in the sidebar and send a message. It appears in Ada's
   window straight away.
2. Hover a message and click **Reply in thread**. The thread opens on the right.
3. Hover another and click **Save for later**. Find it on the **Saved** page.
4. Open the ⋮ menu on a message → **Remind me about this** → pick a time.
5. Open the direct message with Ada and press the headphones button to start a
   **huddle**. Ada joins from her window. (Works on `localhost`; see Part 3 for
   why not on a network address.)
6. Click **Agents** in the left rail. Add a key under **Providers and keys**,
   then ask the **Assistant** "what happened in #design?".

**Other useful commands:** `pnpm test` (unit tests), `pnpm test:e2e`
(end-to-end tests; starts its own database), `pnpm lint`, `pnpm typecheck`,
and `pnpm db:studio` (browse the database; load `.env` first, as in Step 5).

---

## Part 3 — Let other people on your wifi use it

Someone else on the same wifi opens the app in their browser. Nothing is
installed on their machine.

### Step 1 — find your computer's address on the network

macOS:

```bash
ipconfig getifaddr en0
```

Linux:

```bash
hostname -I | awk '{print $1}'
```

Windows (PowerShell):

```powershell
(Get-NetIPAddress -AddressFamily IPv4 | Where-Object InterfaceAlias -like "Wi-Fi*").IPAddress
```

You will get something like `192.168.1.42`. Use that everywhere below.

### Step 2 — tell the app that address

**This is the step people miss.** The app signs your login cookie against the
address you configured. If your colleague opens a different address from the one
configured, they can load the page but **cannot stay logged in**.

**If you used Docker (Part 2, easy way)** — edit `.env` in `~/stoop`:

```bash
BIND_ADDRESS=0.0.0.0
APP_URL=https://192.168.1.42:8443
```

Then `docker compose up -d`. Others open **https://192.168.1.42:8443** and click
through the certificate warning.

**If you are running from source (Part 2, developer way)** — in your root `.env`:

```bash
APP_URL=http://192.168.1.42:3001
STOOP_API_ORIGIN=http://192.168.1.42:3000
```

Stop `pnpm dev`, start it again, and others open **http://192.168.1.42:3001**.

Both ports must be reachable, because the browser talks to the web app on 3001
and the API on 3000.

### Step 3 — let the connection through your firewall

- **macOS**: System Settings → Network → Firewall. Either turn it off on a
  trusted network, or allow incoming connections for `node`.
- **Windows**: allow Node.js on private networks when the pop-up appears.
- **Linux**: `sudo ufw allow 3000/tcp && sudo ufw allow 3001/tcp` if `ufw` is on.

### Step 4 — check it

From your own machine, open `http://192.168.1.42:3001` (the network address, not
`localhost`). If that works, another device will work too.

### Huddles need https (or localhost)

**Voice and screen sharing will not work at `http://192.168.x.x:3001`, and that
is a browser rule rather than a setting.** Browsers only hand a page a
microphone on https or localhost, so on a plain http LAN address the huddle
button is disabled and says why. Everything else works fine over plain http.

Three ways to get huddles working:

1. **Test them on this machine.** Open `http://localhost:3001` and set
   `APP_URL=http://localhost:3001` in `.env`. Two browser profiles on one laptop
   is enough to try a call.
2. **Use the Docker install** (Part 2, the easy way). It serves https on 8443
   with a self-signed certificate, so huddles work for everyone on the wifi once
   they click through the browser warning.
3. **Put a real certificate in front of it** — Part 4, Step 5.

Pick one: `APP_URL` is also what sign-in cookies are signed against, so you
cannot be on the LAN address and `localhost` at the same time.

### Notes for testing together

- Each person needs their **own account**. Invite them from **People → Invite
  people** and send them the link; they create their account from it. (Signing
  up without an invitation stops at "Check your email" — see Part 2.)
- **Phones** on the same wifi work — use the same address.
- This is for **testing on a trusted network**. Do not expose these ports to the
  internet; use Part 4 for that.

---

## Part 4 — Put it on AWS

One EC2 machine running the same four containers. Roughly $15–30 a month on a
small instance.

> **The long version, with an end-to-end test checklist, is in
> [`docs/deploy/aws.md`](docs/deploy/aws.md).** Follow that one for now: the
> repository and the image are private until launch, and it shows how to copy
> the files up and log in to the image registry. It also explains why Amplify
> cannot host this app without losing huddles, live updates and documents.
> Want $0 instead? [`docs/deploy/free.md`](docs/deploy/free.md) does the same on
> Oracle's always-free machine. What follows here is the short version.

### Step 1 — start a machine

- EC2 → Launch instance
- **Image**: Ubuntu 24.04 LTS
- **Type**: `t3.small` to try it, `t3.medium` for a real team (2 vCPU, 4 GB is
  the documented minimum)
- **Disk**: 30 GB
- **Key pair**: create one and download it
- **Security group** (the firewall): allow
  - SSH (22) **from your IP only**
  - HTTP (80) from anywhere
  - HTTPS (443) from anywhere

### Step 2 — connect and install Docker

```bash
ssh -i your-key.pem ubuntu@YOUR_SERVER_IP

sudo apt update && sudo apt install -y docker.io docker-compose-v2
sudo usermod -aG docker $USER
exit
```

Log in again so the group change takes effect.

### Step 3 — install Stoop

Once the repository is public, this is one line (until then, use Steps 4–7 of
`docs/deploy/aws.md`):

```bash
curl -fsSL https://raw.githubusercontent.com/devag7/stoop/main/infra/install.sh | bash
```

### Step 4 — point a domain at it

In your DNS provider, create an **A record** for `chat.yourdomain.com` pointing
at the server's public IP.

### Step 5 — real HTTPS with Caddy

Self-signed certificates are fine on your laptop and wrong on the internet.
Caddy gets a real certificate automatically.

In `~/stoop/.env`:

```bash
APP_URL=https://chat.yourdomain.com
TLS_ENABLED=false
TRUST_PROXY=true
BIND_ADDRESS=127.0.0.1
```

Create `~/stoop/Caddyfile`:

```
chat.yourdomain.com {
    reverse_proxy 127.0.0.1:3000
}
```

Install and start Caddy:

```bash
sudo apt install -y caddy
sudo cp ~/stoop/Caddyfile /etc/caddy/Caddyfile
sudo systemctl restart caddy
cd ~/stoop && docker compose up -d
```

Open `https://chat.yourdomain.com`, and make your first account as described in
Part 2 ("Making the first account").

### Step 6 — lock it down

Set `SIGNUP_ENABLED=false` in `.env` and run `docker compose up -d`. New people
then join by invitation only — which, until email works, is how they join
anyway.

### Step 7 — backups

```bash
cd ~/stoop && ./backup.sh
```

Add it to `crontab -e` to run nightly:

```
0 3 * * * cd /home/ubuntu/stoop && ./backup.sh
```

Copy the backups off the machine (S3, or your own computer). **Back up `.env`
too** — it holds `ENCRYPTION_MASTER_KEY`, and without that key the stored AI
keys can never be decrypted again.

---

## Part 5 — Every setting explained

These live in `.env`. The installer writes most of them for you.

### Must be set

| Setting | What it is |
| --- | --- |
| `DATABASE_URL` | Where PostgreSQL is. (The Docker install builds this for you.) |
| `AUTH_JWT_SECRET` | Signs sign-in tokens; shared by the sign-in server and the app. 32+ characters. Changing it signs everyone out. |
| `ENCRYPTION_MASTER_KEY` | Encrypts AI keys. 32+ characters. **Back this up — there is no recovery.** |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | File storage login. (Docker: taken from `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD`.) |

An older `.env` may still have a `BETTER_AUTH_SECRET` line, from before Stoop
had its own sign-in server. Nothing reads it any more; you can delete it.

### Addresses and networking

| Setting | Default | What it is |
| --- | --- | --- |
| `APP_URL` | `https://localhost:8443` (Docker) | The address people type. Logins fail if it is wrong. |
| `BIND_ADDRESS` | `127.0.0.1` | `127.0.0.1` = this machine only. `0.0.0.0` = anyone who can reach it. |
| `HTTP_PORT` / `HTTPS_PORT` | `3000` / `8443` | Ports on the host. |
| `TRUST_PROXY` | `false` | Set `true` only when something like Caddy sits in front. |
| `TLS_ENABLED` | `true` (Docker) | The app serves HTTPS itself. Set `false` behind a proxy. |
| `STOOP_API_ORIGIN` | empty | Development only: where the web app finds the API. |
| `STOOP_EDITION` | `self-host` | `cloud` turns on the hosted service's landing, pricing and legal pages. The Docker install is always `self-host`. |

### Database, cache, storage

| Setting | Default | What it is |
| --- | --- | --- |
| `POSTGRES_USER` / `POSTGRES_DB` | `stoop` | Database name and owner. |
| `POSTGRES_PASSWORD` | generated | Database password. |
| `STOOP_API_PASSWORD` | generated | Password for the limited database login the app itself uses. |
| `AUTH_DB_PASSWORD` | generated | Password for the sign-in server's own database login. It can reach only its own `auth` tables. |
| `DATABASE_POOL_MAX` | `20` | Maximum database connections. |
| `VALKEY_URL` / `VALKEY_PASSWORD` | — | Cache and queues. |
| `S3_ENDPOINT` | `http://minio:9000` | File storage address. |
| `S3_BUCKET` | `stoop` | Bucket for files, avatars and logos. |
| `S3_FORCE_PATH_STYLE` | `true` | Leave as-is for MinIO. |

### Behaviour

| Setting | Default | What it is |
| --- | --- | --- |
| `SIGNUP_ENABLED` | `true` | Whether strangers can register. Needs email set up; turn off after setup. |
| `LOG_LEVEL` | `info` | `trace`, `debug`, `info`, `warn`, `error`, `fatal`. |
| `AUTH_ATTEMPTS_PER_MINUTE` | `10` | Attempts per address per minute at an API token, the setup link or an invitation. (The sign-in server limits password and link sign-ins itself.) |
| `AGENT_SCHEDULER_ENABLED` | on | Whether this machine runs scheduled agents. |
| `DUE_JOBS_ENABLED` | on | Whether this machine delivers reminders and sends scheduled messages. Off everywhere = they never arrive. |
| `STOOP_ICE_SERVERS` | `[]` | STUN/TURN servers for huddles across difficult networks. |
| `GITHUB_CLIENT_ID` / `_SECRET`, `GOOGLE_CLIENT_ID` / `_SECRET` | empty | Optional "sign in with GitHub / Google". Set both halves or neither. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` | empty | The mail server for confirmation, sign-in and invitation emails. Empty means no email: sign-up is off, and inviting gives you a link to pass on yourself. |
| `MAIL_FROM_ADDRESS`, `MAIL_FROM_NAME` | empty, `Stoop` | Who the email comes from. Required with `SMTP_HOST`. |
| `BACKUP_KEEP` | `14` | How many backups to keep. |

**AI keys are not here.** They are added in the app, per workspace, and stored
encrypted.

---

## Part 6 — When something breaks

**The page will not load**

```bash
docker compose ps          # is everything "running"?
docker compose logs app    # what did it say?
```

**Sign-up says "Check your email" and nothing arrives**

On your own machine (the developer way), it went to Mailpit: open
http://localhost:8025. On a Docker install, check the `SMTP_*` settings in
`.env`, then look at what the sign-in server said:

```bash
docker compose logs auth
```

No email at all? Have someone already in the workspace invite you: the link
creates your account without one.

**I can log in on my machine but my colleague cannot stay logged in**

`APP_URL` does not match the address they are typing. See Part 3, Step 2.

**"Port already in use" / `EADDRINUSE`**

An earlier run is still going. Find it and stop it:

```bash
lsof -nP -iTCP:3000 -sTCP:LISTEN
lsof -nP -iTCP:3001 -sTCP:LISTEN
kill <the pid it prints>
```

For the Docker install, change `HTTP_PORT` / `HTTPS_PORT` in `.env` instead, or
stop whatever else is on those ports.

**"Stoop cannot start — the environment is not valid"**

It lists the variables it wanted. Either `.env` is missing from the project root
(Step 4), or it is there but does not have those lines in it. The message names
every one, so compare that list against your file.

**"DATABASE_URL is not set" when migrating or seeding**

Load `.env` into the terminal first: `set -a; . ./.env; set +a` (Part 2, Step 5).

**Files will not upload**

MinIO is not running or not reachable. `docker compose logs minio`. Everything
else keeps working — attachments fail on their own.

**The browser warns about the certificate**

Expected with a self-signed certificate. Click through on a local install, or
follow Part 4, Step 5 for a real one.

**The huddle button is greyed out**

The page is on a plain http address that is not localhost, so the browser will
not open a microphone. See "Huddles need https (or localhost)" in Part 3.

**Live updates do not arrive, and the console shows a failed WebSocket**

When running from source, the realtime socket is the one thing that cannot go
through the web app's proxy — it dials the API port directly. Check that port
3000 is reachable from the other machine (`curl http://YOUR_IP:3000/api/health`)
and is not firewalled.

**A huddle connects but there is no sound**

The browser blocked the microphone. Check the padlock in the address bar. On a
restrictive network you may need `STOOP_ICE_SERVERS`.

**I forgot my password**

If the install sends email: click **Forgot password?** on the sign-in page.
The link that arrives works for an hour, in the browser you asked from.

If it doesn't send email, whoever runs it sets a new password by hand. In
`~/stoop` (use the person's address and a new password of at least 12
characters):

```bash
docker compose exec postgres psql -U stoop -d stoop -c \
  "update auth.users set encrypted_password = crypt('NEW-PASSWORD', gen_salt('bf', 10)) where email = 'person@example.com'"
```

It prints `UPDATE 1` when it found the account. Tell the person their new
password; they can change it in their profile once they're in. For the sample
accounts on your own computer, running the seed again (Part 2, Step 6) also
puts `stoop-dev-pass` back.

**Starting over from nothing** (deletes all data)

```bash
docker compose down -v
docker compose up -d
```

---

## Where to look next

- `README.md` — what the project is
- `infra/README.md` — upgrades, backups, domains
- `docs/deploy/` — AWS, the free Oracle option, and the hosted setup
- `docs/PROJECT.md` — the full specification and the reasoning behind it
- `infra/.env.example` — every setting with longer notes
