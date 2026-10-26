# Running SprintWire for $0

**Short answer:** Oracle Cloud's *Always Free* ARM machine is the only free tier
that can run the whole stack — always on, with WebSockets — so every feature
works, including huddles and live updates. It is free, but it comes with
conditions you should know about before you build on it. They are all below.

This page was researched in September 2026. Free tiers change without notice;
Oracle changed this one in June without telling anyone. Re-check the
[Always Free limits](https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm)
before you start.

---

## What was considered, and why it is this one

SprintWire is one process that serves the web app *and* the API, holds
WebSockets open (chat, live updates, huddle signalling, collaborative
documents) and runs timers (reminders, scheduled messages, agents). It also needs
Postgres with pgvector, Valkey and S3-compatible storage. That rules a lot out.

| Option | Verdict | Why |
| --- | --- | --- |
| **Oracle Cloud Always Free (ARM)** | **Use this** | 2 OCPU / 12 GB / 200 GB disk / 10 TB outbound per month. Always on, a normal Linux VM, runs Docker Compose unchanged. |
| Google Cloud `e2-micro` | Too small | 1 shared vCPU and about 1 GB of RAM, US regions only, 1 GB of outbound data per month. The database alone would fill it. |
| Render (free) | Does not work | Services sleep after 15 minutes idle, which kills every open connection and stops the timers. The free database expires after 30 days. |
| Railway | Does not work | $1 of credit a month; services pause when it runs out. |
| Fly.io, Koyeb | Not free | No free compute for new accounts. |
| Vercel, Netlify, Cloudflare Workers, Amplify | Cannot run it | Serverless: no long-lived process, no WebSockets, no timers. |

Sources: [Oracle](https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm) ·
[Google Cloud](https://docs.cloud.google.com/free/docs/free-cloud-features) ·
[Render's own comparison](https://render.com/articles/platforms-with-a-real-free-tier-for-developers-in-2026) ·
[Koyeb pricing](https://www.koyeb.com/pricing).

---

## The conditions — read these first

1. **The allowance was halved in June 2026.** It used to be 4 OCPU / 24 GB; it is
   now **2 OCPU / 12 GB** ([InfoQ](https://www.infoq.com/news/2026/07/oracle-cloud-free-tier-limits/)).
   Instances above the new limit were shut down. Everything here fits inside the
   new limit with room to spare — do not create a bigger one.
2. **Idle machines can be reclaimed.** Oracle reclaims an Always Free instance
   when, over 7 days, *all three* hold: CPU (95th percentile) under 20%, network
   under 20%, and memory under 20% (the memory rule applies to ARM shapes). The
   docs promise no warning and no appeal.
3. **This stack idles far below that line.** Measured on a working install: the
   server about 210 MB, Postgres about 40–80 MB, MinIO about 115 MB, Valkey about
   15 MB — roughly **420 MB in total, under 4% of 12 GB**, and near-zero CPU. A
   small team's install *looks idle to Oracle's rule*. Do not rely on the machine
   surviving; rely on your backups (below). Whether upgrading the account to
   Pay-As-You-Go exempts you is **not stated in Oracle's documentation** — ask
   Oracle before you count on it.
4. **You must sign up with a card.** Oracle verifies identity with one. Always
   Free resources are not charged, but a mistake creating a *non*-free resource is,
   so set the budget alarm in Step 2.
5. **Always Free resources must be created in your home region**, chosen at
   sign-up. Pick one near your team. Some regions run out of ARM capacity; if
   creating the instance says "out of capacity", try again later or another
   availability domain.
6. **There is no support.** Nobody at Oracle will help if the machine is reclaimed.

If any of that is a dealbreaker, the honest alternative is a small paid server.
This page will not pretend otherwise.

---

## Step 1 — Create the account and the machine

1. Sign up at oracle.com/cloud/free. Choose your home region carefully.
2. Create a **compute instance**:

   | Setting | Value |
   | --- | --- |
   | Image | Canonical Ubuntu 24.04 (aarch64) |
   | Shape | **VM.Standard.A1.Flex**, **2 OCPU, 12 GB** — no more |
   | Boot volume | 100 GB (the 200 GB free allowance is *shared* by every volume) |
   | Networking | Assign a public IPv4 address to the instance |
   | SSH keys | Generate a pair and download the private key |

3. In the instance's network **security list**, allow inbound TCP **80** and
   **443** from anywhere, and **22** from your own address only. Nothing else:
   Postgres, Valkey and MinIO stay inside the machine.

4. **Ubuntu on Oracle ships with its own firewall rules that block 80 and 443
   even after the security list allows them.** Open them on the machine:

   ```bash
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
   sudo apt install -y iptables-persistent && sudo netfilter-persistent save
   ```

## Step 2 — Put a cost guard on it

Oracle lets you set a budget with an email alert. Do it now: **Billing → Budgets →
Create budget**, amount **$1**, alert at 1%. If anything paid ever gets created
by accident, you hear about it the same day rather than on a statement.

Then keep to three rules: one instance, no load balancer, no extra volumes or
reserved IPs. The instance's own public address is all you need — Caddy (below)
does the job a load balancer would.

## Step 3 — A name for https

Huddles, and every microphone or screen-share, need **https**, and https needs a
name. Free options, at the time of writing:

- **DuckDNS** — a free `yourname.duckdns.org` that points at your instance's
  address. Your own name, no shared limits. Recommended.
- **`<ip-with-dashes>.sslip.io`** — wildcard DNS with no sign-up (for example
  `203-0-113-10.sslip.io`). Works, but you share Let's Encrypt's rate limits with
  everyone else using it.

A domain you already own works best of all: one A record.

## Step 4 onward — the same as AWS

From here the setup is identical to
[`docs/deploy/aws.md`](aws.md): install Docker, copy `infra/` up, log in to the
container registry, write `.env`, `docker compose up -d`, add Caddy, run the
checklist. Follow **Step 3 (Install Docker)** through **Step 10 (Close the door)**
there, with these differences:

- The user is `ubuntu`, and the image is **arm64** — the release workflow already
  publishes both architectures, so `docker compose pull` just works.
- Use your Step 3 name wherever it says `work.yourdomain.com`.
- The defaults are already right for this machine (about 3.4 GB of limits against
  12 GB). You do not need to tune anything to *fit*. If you would like more
  headroom for Postgres, add to `.env`:

  ```bash
  POSTGRES_SHARED_BUFFERS=768MB
  POSTGRES_EFFECTIVE_CACHE_SIZE=3GB
  POSTGRES_MEMORY_LIMIT=2048m
  APP_MEMORY_LIMIT=2048m
  ```

  These change performance under load, not cost: on this tier memory is free.
- Leave `LOG_LEVEL=info`. Container logs already rotate (10 MB × 3 per container),
  so a chatty day cannot fill the disk.

Reminders and scheduled messages run on a timer inside the app container
(`DUE_JOBS_ENABLED`, on by default). Nothing extra to install.

## Backups — the part that makes "free" safe

Because Oracle may reclaim an idle machine, **your backups are what stand between
a reclaimed VM and losing the workspace.** Run the nightly backup from the AWS
guide (`./backup.sh` under `cron`), and **copy the archives off the machine** —
to your laptop or another provider. They include `.env`, which holds the
encryption key for stored AI provider keys; lose that and those keys are
unreadable.

Restoring onto a fresh machine is the same steps again plus `./restore.sh` — a
reclaimed instance costs you an evening, not the data. Test a restore once, on a
throwaway machine, before you need it.

## Updating

Same as AWS: `docker compose pull && docker compose up -d`, or set the three
`DEPLOY_*` secrets and let `.github/workflows/deploy.yml` do it on every green
build.

---

## If Oracle will not have you

Sign-ups are sometimes rejected, and some regions have no ARM capacity. Then, in
order of preference:

1. **A machine you already have, always on** (a spare desktop, a Raspberry Pi 4/5
   with 4 GB or more), exposed through a tunnel service so you open no ports at
   home. This is free if the hardware is; it is only as reliable as your power and
   internet. *(Tunnel services were not researched for this page — check current
   terms.)*
2. **A small paid VPS.** The stack needs about 2 vCPU and 2–4 GB of RAM; the same
   compose file runs unchanged.
