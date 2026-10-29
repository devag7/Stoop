# Stoop — self-hosting

Four containers. One command. No accounts anywhere, no configuration required,
no external services.

```bash
curl -fsSL https://raw.githubusercontent.com/devag7/stoop/main/infra/install.sh | bash
```

That is the whole install. It generates every secret, writes a self-signed
certificate, pulls the images, starts the stack, waits for it to be healthy,
and prints the URL.

---

## Contents

- [What gets installed](#what-gets-installed)
- [Requirements](#requirements)
- [Install](#install)
- [First run](#first-run)
- [Upgrade](#upgrade)
- [Backup and restore](#backup-and-restore)
- [Adding a domain and real TLS](#adding-a-domain-and-real-tls)
- [Changing resource limits](#changing-resource-limits)
- [Local development](#local-development)
- [Troubleshooting](#troubleshooting)
- [Uninstall](#uninstall)

---

## What gets installed

| container | image | published ports | purpose |
|---|---|---|---|
| `app` | `ghcr.io/devag7/stoop` | `3000`, `8443` on `127.0.0.1` | Next.js web app, tRPC API, WebSocket gateway, Hocuspocus document server, BullMQ workers — one Node process |
| `postgres` | `pgvector/pgvector:pg17` | **none** | relational data, full-text search, and vector embeddings |
| `auth` | `supabase/auth` (GoTrue, pinned by digest) | **none** (browsers reach it through the app at `/auth/v1`) | accounts, passwords, confirmation and reset emails, GitHub/Google sign-in |
| `minio` | `cgr.dev/chainguard/minio` (pinned by digest) | **none** | S3-compatible storage for attachments and avatars |

Optional, off unless you turn it on: `valkey` (`valkey/valkey:8-alpine`), shared
presence and live updates for running more than one app replica
(`COMPOSE_PROFILES=valkey` and `VALKEY_URL`; see `.env.example`).

Four is a hard limit, not a current state. Any feature that would need a fifth
required container gets redesigned or made optional
(`docs/PROJECT.md` §13).

**Postgres, the sign-in server, Valkey and MinIO have no host port mapping at all.** They are
reachable only from inside the `stoop` Docker network. There is no
firewall rule to get wrong, because there is nothing listening on the host to
protect.

Files, after installing:

```
~/stoop/
├── docker-compose.yml     the stack
├── .env                   your configuration and every secret   (mode 0600)
├── .env.example           the same file, documented
├── postgres/init.sql      extensions and roles, run once on first boot
├── postgres/auth-init.sql the sign-in server's role and schema, run once on first boot
├── postgres/auth-owner.sql run by restore.sh: gives the sign-in tables back to their role
├── auth/entrypoint.sh     starts the sign-in server from your .env (sign-up only with email)
├── certs/                 self-signed TLS certificate
├── backups/               timestamped archives from ./backup.sh
├── backup.sh
├── restore.sh
└── README.md              this file
```

---

## Requirements

|  | minimum | comfortable |
|---|---|---|
| CPU | 2 vCPU | 4 vCPU |
| RAM | 4 GB | 8 GB |
| Disk | 20 GB | 100 GB+ (attachments grow) |
| OS | Ubuntu 22.04+, Debian 12+, macOS 13+ | any of them |
| Software | Docker Engine 24+ with the Compose v2 plugin | |

Docker Desktop on macOS is fine. Windows works through WSL2 — install Docker
Desktop with the WSL2 backend and run the installer inside your distribution.

The installer checks all of this and tells you exactly what to run if
something is missing.

---

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/devag7/stoop/main/infra/install.sh | bash
```

Prefer to read a script before piping it into a shell? Reasonable:

```bash
curl -fsSLO https://raw.githubusercontent.com/devag7/stoop/main/infra/install.sh
less install.sh
bash install.sh
```

Or install from a clone:

```bash
git clone https://github.com/devag7/stoop.git
./stoop/infra/install.sh
```

### Options

All optional, all environment variables:

```bash
# install somewhere other than ~/stoop
STOOP_DIR=/opt/stoop bash install.sh

# install a specific release instead of main
STOOP_REF=v1.2.0 bash install.sh

# set everything up but do not start the containers
STOOP_NO_START=1 bash install.sh
```

### Re-running it

The installer is idempotent. Running it again on an existing install
re-downloads the compose file, pulls newer images, and restarts the stack. It
**never overwrites your `.env`** — if the file exists and is complete, it is
left exactly as it is. If it exists but is missing required secrets (so the
stack could not start anyway), it is copied to `.env.backup.<timestamp>` and
you are told, in the output, precisely what happened and what to copy back.

### Why it refuses to run as root

`.env` holds every secret for the install, including the key that decrypts
stored AI provider keys, and every backup archive contains a copy. Running as
root makes all of that root-owned, and gives a bug in the script full system
privileges for no benefit — Docker's own daemon already runs as root, and that
is enough.

```bash
adduser stoop
usermod -aG docker stoop
su - stoop
curl -fsSL https://raw.githubusercontent.com/devag7/stoop/main/infra/install.sh | bash
```

If you have considered it and still want root, set `STOOP_ALLOW_ROOT=1`.

---

## First run

1. **Open the URL the installer printed** — `https://localhost:8443`.
2. **Click through the certificate warning.** The certificate is self-signed,
   so your browser cannot vouch for it. This is expected. To make the warning
   go away for real, see [Adding a domain and real TLS](#adding-a-domain-and-real-tls).
3. **Create the first account** from the setup link the installer printed
   (`APP_URL/setup?token=…`; `docker compose logs app | grep setup` shows it
   again). It becomes the owner, needs no email, and stops working once it is
   used. Everyone else joins by invitation link. Email (`SMTP_HOST` and
   friends in `.env`) is optional: it turns on self sign-up, and Stoop then
   emails invitations instead of only showing the link.
4. **Close registration** once your team has signed up: set
   `SIGNUP_ENABLED=false` in `.env` and run `docker compose up -d`.
5. **AI is optional.** Nothing is configured, nothing phones home, and every
   feature except the assistant works without it. To turn it on, add your own
   provider key in *Workspace Settings → AI* (Anthropic, OpenAI, Google,
   OpenRouter), or point it at an Ollama instance for a fully offline setup.
   Keys are per-workspace and stored encrypted in the database — deliberately
   not in `.env`.
6. **Back up `~/stoop/.env` somewhere else.** `ENCRYPTION_MASTER_KEY`
   has no recovery path.

### Everyday commands

Run these from your install directory (`~/stoop` by default):

```bash
docker compose ps                    # what is running, and is it healthy
docker compose logs -f app           # follow the application log
docker compose logs --tail 100 postgres
docker compose restart app           # restart just the app
docker compose down                  # stop everything; volumes are kept
docker compose up -d                 # start it again
```

---

## Upgrade

```bash
cd ~/stoop
./backup.sh                            # always, before an upgrade
docker compose pull
docker compose up -d
```

Database migrations run automatically when the app container starts, before it
accepts any traffic. If a migration fails, the container refuses to start and
says so in its log — it does not start with a half-migrated schema.

### Pinning a version

By default `.env` has `STOOP_VERSION=latest`, so `docker compose pull`
takes whatever is newest. For a production instance, pin it:

```bash
# in .env
STOOP_VERSION=1.4.2
```

Upgrading then means editing that line — a deliberate act with a known
version, rather than a surprise.

`MINIO_IMAGE` is already pinned by digest, so a `pull` cannot change storage
behaviour underneath you. MinIO stopped publishing public images — first on
Docker Hub, then on quay.io — so the default is Chainguard's build of the same
server. It runs as a non-root user (uid 65532); a data volume created by an
older, root-run MinIO image needs `docker run --rm -v stoop_minio_data:/data
alpine chown -R 65532:65532 /data` once before switching.

### Rolling back

```bash
cd ~/stoop
# set STOOP_VERSION back to the previous tag in .env, then:
docker compose up -d
```

If the newer version migrated the schema, roll the data back too:

```bash
./restore.sh backups/stoop-<the-backup-you-took-before-upgrading>.tar.gz
```

---

## Backup and restore

### Taking a backup

```bash
cd ~/stoop
./backup.sh
```

Writes one timestamped `.tar.gz` into `./backups` containing:

| entry | what it is |
|---|---|
| `postgres.dump` | `pg_dump` custom format — compressed, selectively restorable |
| `objects/` | every file in the MinIO bucket |
| `env` | a copy of `.env`, including `ENCRYPTION_MASTER_KEY` |
| `certs/` | the TLS certificate and key |
| `manifest.txt` | versions, sizes, and the exact restore command |

No downtime. `pg_dump` takes a consistent snapshot of a live database.

**The archive contains your secrets.** It is written mode `0600`. Treat a copy
of it exactly like a copy of your production credentials. `.env` is included on
purpose: without that exact `ENCRYPTION_MASTER_KEY`, restored AI provider keys
are permanently undecryptable.

### Retention

Retention is by **count**, not by age: the newest `BACKUP_KEEP` archives are
kept and older ones are deleted. The default is 14.

Count-based retention is deliberate. Age-based retention has a failure mode
where a cron job stops running, the archives age out, and you discover the
problem when you need a restore. With a count, a paused schedule simply stops
adding new archives — it can never expire your last one.

```bash
# in .env
BACKUP_KEEP=30    # keep 30 archives
BACKUP_KEEP=0     # keep everything, prune nothing
```

### Scheduling

```bash
crontab -e
```

```cron
30 3 * * * cd /home/you/stoop && ./backup.sh >> backup.log 2>&1
```

Cron runs with a minimal `PATH`. If `docker` is not found, set it explicitly:

```cron
30 3 * * * cd /home/you/stoop && PATH=/usr/local/bin:/usr/bin:/bin ./backup.sh >> backup.log 2>&1
```

**A backup on the same disk as the data is not a backup.** Copy the archives
off the host:

```bash
rsync -a --delete ~/stoop/backups/ backup-host:/srv/stoop-backups/
```

### Restoring

```bash
cd ~/stoop
./restore.sh backups/stoop-20250131-033000.tar.gz
```

This is destructive, and the script says so before it does anything. It prints
the archive manifest, names the exact database and bucket it is about to
overwrite, and requires you to type `restore <dbname>` to continue.

Before overwriting anything it takes a snapshot of the *current* database into
`./backups/pre-restore-<timestamp>.dump`, so a restore you did not mean to run
is itself reversible.

Flags:

```bash
./restore.sh archive.tar.gz --yes           # no prompt (automated restore tests)
./restore.sh archive.tar.gz --with-env      # also restore .env
./restore.sh archive.tar.gz --no-snapshot   # skip the safety snapshot
```

### Rebuilding on a new machine

```bash
# on the new host
curl -fsSL https://raw.githubusercontent.com/devag7/stoop/main/infra/install.sh | bash
cd ~/stoop
docker compose down
# copy the archive across, then:
./restore.sh /path/to/stoop-20250131-033000.tar.gz --with-env
```

`--with-env` matters here: it brings back the original
`ENCRYPTION_MASTER_KEY`, without which stored AI provider keys cannot be
decrypted. The script warns you when it detects the mismatch.

---

## Adding a domain and real TLS

The default install is bound to `127.0.0.1` and uses a self-signed
certificate. That is correct for trying it out and wrong for a team. Here is
how to put it on a real domain.

### 1. Point DNS at the host

Create an `A` record for `chat.example.com` pointing at the host's public IP.
Wait for it to resolve:

```bash
dig +short chat.example.com
```

### 2. Tell Stoop its public address

In `.env`:

```bash
APP_URL=https://chat.example.com   # must match what users type, exactly
TLS_ENABLED=false                  # the proxy terminates TLS now
TRUST_PROXY=true                   # trust X-Forwarded-For / -Proto
BIND_ADDRESS=127.0.0.1             # keep the app off the public interface
```

`APP_URL` is not cosmetic. Session cookies and OAuth redirects are validated
against it — if it does not match reality, logins fail silently.

`TRUST_PROXY=true` should only ever be set when something really is in front
of the app. Trusting those headers with nothing in front lets any client spoof
its own IP address.

### 3a. Caddy (recommended — certificates are automatic)

The compose file has a commented-out Caddy service. Uncomment it, add
`caddy_data:` and `caddy_config:` to the `volumes:` block, and create
`~/stoop/Caddyfile`:

```caddy
chat.example.com {
    reverse_proxy app:3000
}
```

```bash
docker compose up -d
```

Caddy obtains and renews a Let's Encrypt certificate on its own. Ports 80 and
443 must be free and reachable from the internet.

Note that Caddy is a *fifth container*. It is commented out and never part of
the default install, precisely because of the four-container rule — it is an
opt-in you choose, not a tax everyone pays.

### 3b. nginx on the host (no extra container)

If you already run nginx, keep the container count at four. Publish the app on
localhost (the default) and proxy to it:

```nginx
server {
    listen 443 ssl http2;
    server_name chat.example.com;

    ssl_certificate     /etc/letsencrypt/live/chat.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/chat.example.com/privkey.pem;

    client_max_body_size 100M;   # file attachments

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;

        # Required — realtime collaboration and presence run over WebSockets.
        proxy_set_header Upgrade    $http_upgrade;
        proxy_set_header Connection "upgrade";

        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Long-lived connections: documents and chat hold sockets open.
        proxy_read_timeout  3600s;
        proxy_send_timeout  3600s;
    }
}

server {
    listen 80;
    server_name chat.example.com;
    return 301 https://$host$request_uri;
}
```

Get the certificate with `certbot --nginx -d chat.example.com`.

The `Upgrade` / `Connection` headers are not optional. Without them, new
messages will not arrive live, presence will not appear, and collaborative documents
will not sync — while the rest of the app looks fine, which makes it a
miserable bug to diagnose.

### 4. Exposing without a proxy (not recommended)

If you must, set `BIND_ADDRESS=0.0.0.0` and keep `TLS_ENABLED=true`. Users get
a certificate warning on every device forever. Use a proxy.

---

## Changing resource limits

Every container has a CPU and memory ceiling, set in `.env` and enforced by
`deploy.resources.limits` in `docker-compose.yml`. Defaults sum to about
3.4 GB, sized for the 4 GB minimum host.

```bash
# in .env — defaults
APP_CPU_LIMIT=2
APP_MEMORY_LIMIT=1536m
POSTGRES_CPU_LIMIT=2
POSTGRES_MEMORY_LIMIT=1024m
VALKEY_CPU_LIMIT=1
VALKEY_MEMORY_LIMIT=384m
MINIO_CPU_LIMIT=1
MINIO_MEMORY_LIMIT=512m
```

Apply with `docker compose up -d`.

A container that exceeds its memory limit is killed by the kernel and
restarted. **If a service is restart-looping, check these first** —
`docker inspect --format '{{.State.OOMKilled}}' stoop-app-1` will tell
you outright.

### Suggested sizing

| host | app | postgres | valkey | minio | also raise |
|---|---|---|---|---|---|
| 4 GB (minimum) | 1536m | 1024m | 384m | 512m | — |
| 8 GB | 3g | 2g | 512m | 1g | `POSTGRES_SHARED_BUFFERS=512MB`, `POSTGRES_EFFECTIVE_CACHE_SIZE=4GB` |
| 16 GB | 6g | 4g | 1g | 2g | `POSTGRES_SHARED_BUFFERS=2GB`, `POSTGRES_EFFECTIVE_CACHE_SIZE=8GB`, `DATABASE_POOL_MAX=40` |

Raising `POSTGRES_MEMORY_LIMIT` alone does very little. Postgres only uses
what its own settings allow, so raise `POSTGRES_SHARED_BUFFERS` and
`POSTGRES_EFFECTIVE_CACHE_SIZE` alongside it. A rule of thumb: `shared_buffers`
at 25% of the container's memory limit, `effective_cache_size` at 50–75%.

`VALKEY_MAXMEMORY` should stay comfortably below `VALKEY_MEMORY_LIMIT`.
The eviction policy is fixed at `noeviction` so that a full Valkey fails loudly
instead of silently dropping queued jobs — if you hit the ceiling, raise the
number rather than changing the policy.

---

## Local development

```bash
git clone https://github.com/devag7/stoop.git
cd stoop/infra
./install.sh                      # generates .env in this directory
docker compose -f docker-compose.yml -f docker-compose.dev.yml up
```

The dev overlay:

- builds `app` from `../Dockerfile` (the `dev` stage) instead of pulling
- bind-mounts the whole repository for hot reload
- publishes Postgres (`5432`), Valkey (`6379`) and MinIO (`9000`, console
  `9001`) on `127.0.0.1` so you can point `psql`, `valkey-cli` and
  `drizzle-kit` at them
- serves plain HTTP on `http://localhost:3000`
- opens the Node inspector on `9229`
- logs every SQL statement Postgres receives

Set it once for the shell:

```bash
export COMPOSE_FILE=docker-compose.yml:docker-compose.dev.yml
docker compose up
```

`node_modules` lives in a container-owned volume, not on your host, so native
modules are always built for the container's platform. After changing a
dependency:

```bash
docker compose restart app        # reinstall runs on start
```

**Do not use the dev overlay on anything but your own machine.** It publishes
database and storage ports.

---

## Troubleshooting

### `docker: command not found`

Docker is not installed.

```bash
# Ubuntu / Debian
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER" && newgrp docker

# macOS
brew install --cask docker      # then open Docker Desktop once
```

### `permission denied while trying to connect to the Docker daemon socket`

Your user is not in the `docker` group.

```bash
sudo usermod -aG docker "$USER"
newgrp docker
docker run --rm hello-world     # should print a welcome message
```

Group membership only applies to shells started afterwards. If it still fails,
log out and back in.

### `docker compose` says it is not a docker command

You have Docker but not the Compose v2 plugin.

```bash
sudo apt-get install -y docker-compose-plugin   # Debian/Ubuntu
docker compose version                          # verify
```

The old standalone `docker-compose` (v1) is end-of-life and is not supported.

### The installer says a port is in use

Something else is already listening on 3000 or 8443.

```bash
sudo lsof -nP -iTCP:3000 -sTCP:LISTEN
```

Either stop it, or pick different ports in `.env`:

```bash
HTTP_PORT=3100
HTTPS_PORT=8543
APP_URL=https://localhost:8543   # must match
```

Then `docker compose up -d`.

### A container keeps restarting

```bash
docker compose ps                                   # which one, and why
docker compose logs --tail 100 <service>
docker inspect --format '{{.State.OOMKilled}}' stoop-app-1
```

`true` means it ran out of memory. Raise the limit for that service in `.env`,
or give the host more RAM. This is the single most common cause on a 4 GB box
that also runs other things.

### The app is unhealthy but the log looks fine

The healthcheck calls `/api/health` inside the container. If that endpoint is
slow on first boot (migrations, index builds), the container is marked
unhealthy for a while and then recovers. Give it up to five minutes on a slow
disk before assuming something is wrong.

```bash
docker compose logs -f app
```

### `password authentication failed for user "stoop"`

`POSTGRES_PASSWORD` in `.env` no longer matches the password inside the
Postgres volume. Postgres only reads that variable when it initialises an
*empty* data directory, so editing `.env` afterwards changes nothing.

Set the real password to match:

```bash
docker compose exec postgres \
  psql -U stoop -c "ALTER ROLE stoop PASSWORD 'the-value-from-your-env'"
```

### Changes to `postgres/init.sql` have no effect

By design. It runs exactly once, against an empty data directory. Apply the
change by hand instead:

```bash
docker compose exec -T postgres psql -U stoop -d stoop
```

### Browser warns the certificate is not trusted

Correct — it is self-signed. Click through it, or set up a real certificate:
[Adding a domain and real TLS](#adding-a-domain-and-real-tls).

The certificate is valid for 825 days. To regenerate it:

```bash
rm ~/stoop/certs/server.*
bash install.sh          # regenerates only what is missing
```

### Messages do not arrive live behind my reverse proxy

Your proxy is not forwarding WebSocket upgrades. See the nginx block above —
the `Upgrade` and `Connection` headers are mandatory. Live messages, typing,
presence, huddles and collaborative documents all depend on them.

### File uploads fail with a 413

Your reverse proxy is capping the request body. In nginx:

```nginx
client_max_body_size 100M;
```

### Where do I find everything?

```bash
docker compose config                # the fully resolved configuration
docker compose ps --format json      # machine-readable status
docker volume ls | grep stoop   # the four data volumes
docker stats                         # live CPU/memory per container
```

---

## Uninstall

Stop everything, keep the data:

```bash
cd ~/stoop
docker compose down
```

Delete everything, including all data — **this is irreversible**:

```bash
cd ~/stoop
./backup.sh                     # seriously
docker compose down -v          # -v destroys the volumes
cd ~ && rm -rf ~/stoop
```

`docker compose down -v` removes `stoop_postgres_data`,
`stoop_valkey_data` and `stoop_minio_data`. There is no undo.
