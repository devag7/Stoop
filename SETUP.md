# SprintWire — Setup and What It Does

Plain language. No jargon. Read the part you need.

- **[Part 1 — What this app can do](#part-1--what-this-app-can-do)** (every feature, small ones included)
- **[Part 2 — Run it on your own computer](#part-2--run-it-on-your-own-computer)**
- **[Part 3 — Let other people on your wifi use it](#part-3--let-other-people-on-your-wifi-use-it)**
- **[Part 4 — Put it on AWS](#part-4--put-it-on-aws)**
- **[Part 5 — Every setting explained](#part-5--every-setting-explained)**
- **[Part 6 — When something breaks](#part-6--when-something-breaks)**

---

## Part 1 — What this app can do

SprintWire is three tools in one: a task tracker, a chat app, and documents. The
point is that they are not separate. A chat message can become a task, and that
task keeps the conversation attached to it.

### Tasks (the "Work" section)

- **Five ways to look at the same work**: Board (cards in columns you drag),
  List (rows you can tick off), Table (a spreadsheet), Calendar (by date), and
  Timeline (bars across weeks).
- **Projects** hold tasks. Each project has its own columns (Backlog, Todo, In
  Progress, Done — you choose).
- **New task button** that asks for the title, description, status, priority,
  person, and due date in one go.
- **Quick add** at the bottom of any board column, for when you only have a title.
- **Drag a card** between columns with a mouse, or move it with the keyboard.
- **Tick a task done** straight from the List view.
- **Priority** (Urgent, High, Medium, Low) shown in words and colour.
- **Assign people** — one or many.
- **Labels** with colours.
- **Due dates and start dates.** Overdue shows in red everywhere.
- **Sub-tasks** (a task inside a task) with a count on the card.
- **Estimates** — size work in points, on a scale you define.
- **Cycles** (sprints) — a time box with a start and end.
- **Modules** — group tasks by area or feature.
- **Custom fields** — add your own fields (text, number, date, dropdown, person)
  per project.
- **Time tracking** — start a timer, or log time by hand.
- **Task history** — every change is recorded, with who did it.
- **Links between tasks** — blocks, relates to, duplicates.
- **Files on a task** with previews.
- **Filter** by text, person, or priority. **Save a filter** as a view, and share
  it with the workspace.
- **Goals** — bigger outcomes that tasks roll up into.
- **Intake** — a request queue that turns requests into tasks.

### Chat

- **Channels** (public or private) and **direct messages** with one or many people.
- **Threads** — replies to a message, in a side panel.
- **Formatting** — bold, italic, strikethrough, inline code, code blocks,
  quotes, and bullet lists, with a toolbar and ⌘B / ⌘I shortcuts.
- **Emoji reactions**, showing who reacted.
- **Mentions** — a person, a `@team`, or `@channel`. Mention a task and it links
  both ways with a live status chip.
- **Files** — drag and drop onto the message box, paste a screenshot, or pick a
  file. Images, video and audio play inline; PDFs, text, code, CSV, JSON and
  Markdown open in a viewer; anything else can be downloaded. You can rename or
  remove a file you posted.
- **Pin** important messages to a channel. **Save** messages to your own list.
- **Edit or delete** your own messages.
- **Drafts** survive closing the tab.
- **Unread markers** and a "New" divider.
- **Channel bookmarks** — links pinned to the top of a channel.
- **Per-channel notification level** — all, mentions only, or nothing.
- **Turn any message into a task**, keeping the thread as context.

### Huddles (voice calls)

- **Live audio in any channel**, started from the headphones button.
- **Screen sharing**, with a full-screen view.
- **A floating window** you can collapse to a small pill while you keep working.
- **Mute**, see who is talking, and see who is sharing.
- Audio goes **browser to browser** — it never passes through the server.

### Documents

- **Collaborative editing** — two people typing at once, with live cursors.
- Documents can be **linked to tasks**.

### Notifications and your inbox

- **One inbox** for mentions, replies, assignments, reactions and direct messages.
- **Tabs**: all, mentions, messages, threads, reactions, assigned.
- **Toast pop-ups** while you are using the app.
- **Desktop notifications** when the tab is in the background (you opt in).
- **Do not disturb** — pause for 30 minutes, an hour, or until tomorrow. Nothing
  is lost; it waits in your inbox.
- **A status** with an emoji and an optional expiry ("In a meeting", until 3pm).

### You and your workspace

- **Your profile** — full name, display name, timezone, and a profile picture.
- **Sign out**, from the menu under your avatar.
- **Workspace logo**, name, description and timezone.
- **People** — invite by email or a link, set roles (owner, admin, member, guest),
  remove people.
- **Teams** — named groups you can mention.
- **Multiple workspaces**, with a switcher.
- **Light and dark theme.**
- **Search** across tasks, messages and documents.
- **Command palette** (⌘K) to jump anywhere.
- **Keyboard shortcuts** (⌘/ shows them).

### AI (optional — off until you add a key)

- **An assistant** that can actually do things: create tasks, move them, reply.
- **Your own API key** (Anthropic, Google, OpenAI-compatible, or Ollama running
  locally). Keys are encrypted in the database.
- **It asks before it writes.** Every change is proposed and waits for your approval.
- **Scheduled agents** — run a prompt on a schedule and post the result to a channel.
- **Automations** — when this happens, do that.
- **Claude Desktop / Claude Code** can connect over MCP with a workspace token.

### Safety

- Every tenant table has row-level security in the database.
- AI keys are encrypted with a master key you hold.
- Rate limits on sign-in.
- An audit record for every AI turn.

---

## Part 2 — Run it on your own computer

### The easy way (Docker) — recommended

You need **Docker Desktop** installed and running.

```bash
curl -fsSL https://raw.githubusercontent.com/devag7/sprintwire/main/infra/install.sh | bash
```

This starts four containers (the app, PostgreSQL, Valkey, MinIO), generates all
passwords for you, and prints the address when it is ready — normally
`https://localhost:8443`.

Your browser will warn about the certificate the first time. That is expected:
the certificate is self-signed because nobody else issued it. Click through it.

Then: open the address, create your account (the first account becomes the
owner), and you are in.

**Everyday commands**, run inside the install folder (`~/sprintwire`):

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

The compose files refuse to start without these, on purpose. Copy the example
and fill in four values:

```bash
cp infra/.env.example infra/.env
```

Then edit `infra/.env` and set each of these to something random
(`openssl rand -hex 16` gives you one):

```bash
POSTGRES_PASSWORD=...
SPRINTWIRE_API_PASSWORD=...
VALKEY_PASSWORD=...
MINIO_ROOT_USER=sprintwire
MINIO_ROOT_PASSWORD=...          # at least 8 characters
BETTER_AUTH_SECRET=...           # openssl rand -hex 32
ENCRYPTION_MASTER_KEY=...        # openssl rand -hex 32
```

**Step 3 — start only the database, cache and file storage**

The dev compose file is an *overlay* on the main one, so both are passed. Name
the three services explicitly — without the names it also starts the whole app
in a container on port 3000, which then fights the `pnpm dev` you are about to
run.

```bash
cd infra
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d postgres valkey minio
cd ..
```

That gives you PostgreSQL on 5432, Valkey on 6379, and MinIO on 9000 (its
console is on 9001).

**Step 4 — create a `.env` file in the project root**

This is the one the app reads when you run it from source. Use the same
passwords you just put in `infra/.env`:

```bash
DATABASE_URL=postgres://sprintwire:YOUR_POSTGRES_PASSWORD@127.0.0.1:5432/sprintwire
VALKEY_URL=redis://:YOUR_VALKEY_PASSWORD@127.0.0.1:6379/0
APP_URL=http://localhost:3001
BETTER_AUTH_SECRET=YOUR_BETTER_AUTH_SECRET
ENCRYPTION_MASTER_KEY=YOUR_ENCRYPTION_MASTER_KEY
S3_ENDPOINT=http://127.0.0.1:9000
S3_ACCESS_KEY_ID=YOUR_MINIO_ROOT_USER
S3_SECRET_ACCESS_KEY=YOUR_MINIO_ROOT_PASSWORD
S3_BUCKET=sprintwire
S3_FORCE_PATH_STYLE=true
SIGNUP_ENABLED=true
SPRINTWIRE_API_ORIGIN=http://localhost:3000
```

`SPRINTWIRE_API_ORIGIN` is what lets the web app (port 3001) reach the API
(port 3000) while they are two processes. Without it, sign-in, file uploads and
profile pictures all fail with a 404.

**Step 5 — build the packages and create the tables**

```bash
pnpm build
pnpm db:migrate
```

`pnpm build` first because the seed below runs compiled JavaScript — without it
you get "cannot find dist/seed.js".

**Step 6 — add sample data (optional but useful)**

```bash
pnpm --filter @sprintwire/db seed
```

This creates a workspace with a board, and two accounts to try things with:

| Email | Password | Role |
| --- | --- | --- |
| `dev@sprintwire.local` | `sprintwire-dev` | Owner |
| `ada@sprintwire.local` | `sprintwire-dev` | Member |

Sign in as each in two different browsers to try direct messages and huddles
between them. The seed refuses to run in production.

**Step 7 — start it**

```bash
pnpm dev
```

Two things start: the **API on port 3000** and the **web app on port 3001**.
Open **http://localhost:3001**.

The API reads the `.env` you just wrote. Anything already set in your shell wins
over the file, so exporting a variable for one run still works.

**Other useful commands**

```bash
pnpm test          # unit tests
pnpm test:e2e      # end-to-end tests (starts its own database)
pnpm lint          # style and correctness checks
pnpm typecheck     # TypeScript checks
pnpm db:studio     # browse the database in a web UI
```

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

**If you used Docker (Part 2, easy way)** — edit `.env` in `~/sprintwire`:

```bash
BIND_ADDRESS=0.0.0.0
APP_URL=https://192.168.1.42:8443
```

Then `docker compose up -d`. Others open **https://192.168.1.42:8443** and click
through the certificate warning.

**If you are running from source (Part 2, developer way)** — in your root `.env`:

```bash
APP_URL=http://192.168.1.42:3001
SPRINTWIRE_API_ORIGIN=http://192.168.1.42:3000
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
microphone in a "secure context": https, or localhost. On a plain http LAN
address `navigator.mediaDevices` does not exist at all, so the huddle button is
disabled and says why.

Everything else — chat, tasks, files, live updates — works fine over plain http
on your wifi. Only the microphone and screen share are affected.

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

- Each person needs their **own account**. Either leave `SIGNUP_ENABLED=true` so
  they can register, or invite them from **People** in settings.
- **Huddles** work on one wifi network with no extra setup.
- **Phones** on the same wifi work — use the same address.
- This is for **testing on a trusted network**. Do not expose these ports to the
  internet; use Part 4 for that.

---

## Part 4 — Put it on AWS

One EC2 machine running the same four containers. Roughly $15–30 a month on a
small instance.

> **The long version, with an end-to-end test checklist, is in
> [`docs/deploy/aws.md`](docs/deploy/aws.md).** It covers a private repository and a
> private image, which is what this one is, and it explains why Amplify cannot
> host this app without losing huddles, live updates and documents. What
> follows here is the short version.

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

### Step 3 — install SprintWire

```bash
ssh -i your-key.pem ubuntu@YOUR_SERVER_IP
curl -fsSL https://raw.githubusercontent.com/devag7/sprintwire/main/infra/install.sh | bash
```

### Step 4 — point a domain at it

In your DNS provider, create an **A record** for `work.yourdomain.com` pointing
at the server's public IP.

### Step 5 — real HTTPS with Caddy

Self-signed certificates are fine on your laptop and wrong on the internet.
Caddy gets a real certificate automatically.

In `~/sprintwire/.env`:

```bash
APP_URL=https://work.yourdomain.com
TLS_ENABLED=false
TRUST_PROXY=true
BIND_ADDRESS=127.0.0.1
```

Create `~/sprintwire/Caddyfile`:

```
work.yourdomain.com {
    reverse_proxy 127.0.0.1:3000
}
```

Install and start Caddy:

```bash
sudo apt install -y caddy
sudo cp ~/sprintwire/Caddyfile /etc/caddy/Caddyfile
sudo systemctl restart caddy
cd ~/sprintwire && docker compose up -d
```

Open `https://work.yourdomain.com`.

### Step 6 — lock it down

After everyone has an account, set `SIGNUP_ENABLED=false` in `.env` and run
`docker compose up -d`. New people then join by invitation only.

### Step 7 — backups

```bash
cd ~/sprintwire && ./backup.sh
```

Add it to `crontab -e` to run nightly:

```
0 3 * * * cd /home/ubuntu/sprintwire && ./backup.sh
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
| `DATABASE_URL` | Where PostgreSQL is. |
| `BETTER_AUTH_SECRET` | Signs login cookies. 32+ characters. Changing it logs everyone out. |
| `ENCRYPTION_MASTER_KEY` | Encrypts AI keys. 32+ characters. **Back this up — there is no recovery.** |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | File storage login. |

### Addresses and networking

| Setting | Default | What it is |
| --- | --- | --- |
| `APP_URL` | `http://localhost:3000` | The address people type. Logins fail if it is wrong. |
| `BIND_ADDRESS` | `127.0.0.1` | `127.0.0.1` = this machine only. `0.0.0.0` = anyone who can reach it. |
| `HTTP_PORT` / `HTTPS_PORT` | `3000` / `8443` | Ports on the host. |
| `TRUST_PROXY` | `false` | Set `true` only when something like Caddy sits in front. |
| `TLS_ENABLED` | `true` | The app serves HTTPS itself. Set `false` behind a proxy. |
| `SPRINTWIRE_API_ORIGIN` | `http://127.0.0.1:3000` | Development only: where the web app finds the API. |

### Database, cache, storage

| Setting | Default | What it is |
| --- | --- | --- |
| `POSTGRES_USER` / `POSTGRES_DB` | `sprintwire` | Database name and owner. |
| `POSTGRES_PASSWORD` | generated | Database password. |
| `DATABASE_POOL_MAX` | `20` | Maximum database connections. |
| `VALKEY_URL` / `VALKEY_PASSWORD` | — | Cache and queues. |
| `S3_ENDPOINT` | `http://minio:9000` | File storage address. |
| `S3_BUCKET` | `sprintwire` | Bucket for files, avatars and logos. |
| `S3_FORCE_PATH_STYLE` | `true` | Leave as-is for MinIO. |

### Behaviour

| Setting | Default | What it is |
| --- | --- | --- |
| `SIGNUP_ENABLED` | `true` | Whether strangers can register. Turn off after setup. |
| `LOG_LEVEL` | `info` | `trace`, `debug`, `info`, `warn`, `error`. |
| `AUTH_ATTEMPTS_PER_MINUTE` | `10` | Sign-in attempts per address per minute. |
| `AGENT_SCHEDULER_ENABLED` | on | Whether this machine runs scheduled agents. |
| `SPRINTWIRE_ICE_SERVERS` | `[]` | STUN/TURN servers for huddles across difficult networks. |
| `SMTP_URL`, `SMTP_FROM` | empty | Email. Without it, invitations give you a link to copy. |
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

**"SprintWire cannot start — the environment is not valid"**

It lists the variables it wanted. Either `.env` is missing from the project root
(Step 4), or it is there but does not have those lines in it. The message names
every one, so compare that list against your file.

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

The realtime socket is the one thing that cannot go through the web app's proxy
— it dials the API port directly. Check that port 3000 is reachable from the
other machine (`curl http://YOUR_IP:3000/api/health`) and is not firewalled.

**A huddle connects but there is no sound**

The browser blocked the microphone. Check the padlock in the address bar. On a
restrictive network you may need `SPRINTWIRE_ICE_SERVERS`.

**I forgot my password and there is no email set up**

Reset it from the database, or ask an admin.

**Starting over from nothing** (deletes all data)

```bash
docker compose down -v
docker compose up -d
```

---

## Where to look next

- `README.md` — what the project is
- `infra/README.md` — upgrades, backups, domains
- `docs/PROJECT.md` — the full specification and the reasoning behind it
- `infra/.env.example` — every setting with longer notes
