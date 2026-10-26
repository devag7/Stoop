# Deploying SprintWire to AWS, end to end

One EC2 machine running the four containers, behind a real certificate. Every
feature works on this setup — including huddles, which need https.

Roughly $15–30 a month on a small instance. Want $0 instead? See
[`free.md`](free.md) — same setup on Oracle's always-free ARM machine, with the
catches spelled out.

**Why not Amplify:** Amplify Hosting deploys a Next.js app onto managed
compute. SprintWire is one process that serves Next *and* the API, and holds
WebSockets open for live updates, huddle signalling and collaborative
documents, plus a scheduler on timers. There is nowhere in Amplify to run that,
so chat, tasks, sign-in, huddles and documents would all be gone. This is the
path that keeps them.

---

## Before you start

You need:

- An AWS account.
- A domain you can add a DNS record to. **Huddles do not work without https**,
  and https needs a domain.
- A GitHub personal access token with **`read:packages`** — the container image
  is private, like the repository. Make one at
  https://github.com/settings/tokens (classic token is fine).

---

## Step 1 — Launch the machine

EC2 → Launch instance.

| Setting | Value |
| --- | --- |
| Name | `sprintwire` |
| Image | Ubuntu Server 24.04 LTS |
| Type | `t3.small` to try it · `t3.medium` for a real team |
| Key pair | Create one, download the `.pem` |
| Storage | 30 GB gp3 |

**Security group** — this is the part that matters:

| Type | Port | Source |
| --- | --- | --- |
| SSH | 22 | **My IP** (not anywhere) |
| HTTP | 80 | Anywhere |
| HTTPS | 443 | Anywhere |

Nothing else. Postgres, Valkey and MinIO stay inside the machine; the app is
reached only through 80 and 443.

Then allocate an **Elastic IP** and associate it with the instance, so the
address survives a reboot.

---

## Step 2 — Point your domain at it

In your DNS provider, add an **A record**:

```
work.yourdomain.com  →  <the Elastic IP>
```

Do this now — the certificate step needs DNS to have propagated.

---

## Step 3 — Install Docker

```bash
ssh -i your-key.pem ubuntu@<the Elastic IP>

sudo apt update && sudo apt install -y docker.io docker-compose-v2
sudo usermod -aG docker $USER
exit
```

Log in again so the group change applies:

```bash
ssh -i your-key.pem ubuntu@<the Elastic IP>
docker ps        # should print an empty table, not a permission error
```

---

## Step 4 — Get the deployment files onto the machine

The repository is private, so the usual one-line installer cannot fetch them.
Copy them up from your laptop instead — run this **on your laptop**, from the
project folder:

```bash
scp -i your-key.pem -r infra ubuntu@<the Elastic IP>:~/sprintwire-infra
```

Then back on the server:

```bash
mkdir -p ~/sprintwire && mv ~/sprintwire-infra/* ~/sprintwire/ && cd ~/sprintwire
```

---

## Step 5 — Let the machine pull the image

The image is private too, so log in to the registry once:

```bash
echo 'YOUR_GITHUB_TOKEN' | docker login ghcr.io -u devag7 --password-stdin
```

(If you would rather not do this, open
https://github.com/users/devag7/packages/container/sprintwire/settings and set
the package to public. Then skip this step.)

---

## Step 6 — Write the configuration

```bash
cd ~/sprintwire
cp .env.example .env
```

Generate the secrets:

```bash
for name in POSTGRES_PASSWORD SPRINTWIRE_API_PASSWORD VALKEY_PASSWORD MINIO_ROOT_PASSWORD; do
  echo "$name=$(openssl rand -hex 16)"
done
echo "BETTER_AUTH_SECRET=$(openssl rand -hex 32)"
echo "ENCRYPTION_MASTER_KEY=$(openssl rand -hex 32)"
```

Open `.env` and set those values, plus:

```bash
APP_URL=https://work.yourdomain.com
TLS_ENABLED=false          # Caddy terminates TLS, not the app
TRUST_PROXY=true           # Caddy is in front, so forwarded headers are real
BIND_ADDRESS=127.0.0.1     # only Caddy may reach the app
MINIO_ROOT_USER=sprintwire
SIGNUP_ENABLED=true        # turn this off after your accounts exist
```

**Back up `ENCRYPTION_MASTER_KEY` somewhere off this machine.** Lose it and
every stored AI provider key becomes permanently unreadable.

---

## Step 7 — Start it

```bash
cd ~/sprintwire
docker compose pull
docker compose up -d
docker compose ps          # all four should say "running"
curl -s localhost:3000/api/health
```

Health should print `{"status":"ok","database":"ok","storage":"ok",...}`.
Migrations run automatically when the container starts.

---

## Step 8 — Real HTTPS with Caddy

```bash
sudo apt install -y caddy
sudo tee /etc/caddy/Caddyfile >/dev/null <<'EOF'
work.yourdomain.com {
    reverse_proxy 127.0.0.1:3000
}
EOF
sudo systemctl restart caddy
```

Caddy gets a certificate from Let's Encrypt on its own. Give it a minute, then
open **https://work.yourdomain.com**.

Caddy proxies WebSockets without any extra configuration, which is what live
updates, huddles and documents need.

---

## Step 9 — Test it end to end

Work down this list. Every item should pass on the deployed site.

**Accounts**
- [ ] Open the site — the sign-in page loads over https with no warning
- [ ] Create an account (the first one becomes the workspace owner)
- [ ] Sign out, sign back in
- [ ] Your profile: change your name, upload a picture, and see it beside your messages

**Chat**
- [ ] Create a channel and post a message
- [ ] Formatting: `*bold*`, `_italic_`, a code block, a bullet list
- [ ] Drag a file onto the message box; paste a screenshot
- [ ] An image shows inline; a PDF, CSV and text file open in the viewer
- [ ] Rename one of your files, then remove it
- [ ] Reply in a thread; add an emoji reaction
- [ ] Invite a second person (Settings → People) and open the link in another browser
- [ ] **Live updates:** with both browsers open, post from one — it appears in the other within a second

**Huddles — the reason https matters**
- [ ] Press the headphones button in a channel. It must **not** be greyed out
- [ ] The other browser sees the call and can join
- [ ] You can hear each other
- [ ] Share a screen; open it full screen; stop sharing
- [ ] Leave — the tile disappears for the other person

**Work**
- [ ] Create a project, then a task with the New task button
- [ ] Drag a card between columns; reload — it stayed
- [ ] Tick a task done from the List view
- [ ] Check the Board, List, Table, Calendar and Timeline views
- [ ] Turn a chat message into a task, and follow the link back to the conversation

**The rest**
- [ ] Inbox shows mentions and assignments
- [ ] Search finds a message and a task
- [ ] Workspace settings: set a logo, and see it on the left rail
- [ ] ⌘K opens the command palette

If a huddle is the only thing failing, check the padlock: a certificate warning
means Caddy has not finished, and browsers do not give a microphone to a page
they do not trust.

---

## Step 10 — Close the door

Once everybody has an account:

```bash
cd ~/sprintwire
sed -i 's/^SIGNUP_ENABLED=true/SIGNUP_ENABLED=false/' .env
docker compose up -d
```

New people then join by invitation only.

---

## Updating

Every push to `main` builds a new image. On the server:

```bash
cd ~/sprintwire
docker compose pull && docker compose up -d
```

To go back to a known-good build, pin it and start again:

```bash
echo 'SPRINTWIRE_VERSION=sha-<the commit sha>' >> .env
docker compose up -d
```

`.github/workflows/deploy.yml` can do the pull for you on every green build —
see the comments at the top of that file for the three secrets it needs.

---

## Backups

```bash
cd ~/sprintwire && ./backup.sh
```

Nightly, with `crontab -e`:

```
0 3 * * * cd /home/ubuntu/sprintwire && ./backup.sh
```

Copy the archives off the machine. They include `.env`, which holds the
encryption key.

---

## When something is wrong

| What you see | What it is |
| --- | --- |
| Certificate warning | Caddy has not issued yet. `sudo journalctl -u caddy -n 50`. Check DNS points at this machine |
| `docker compose pull` says unauthorized | Step 5. The token needs `read:packages` |
| Health says `storage: unreachable` | MinIO is down: `docker compose logs minio`. Everything except file uploads keeps working |
| Huddle button greyed out | The page is not on https. Check the padlock |
| Live updates do not arrive | Caddy must proxy the whole site, not only `/`. The Caddyfile above does |
| Site unreachable, containers fine | Security group is missing 80/443, or `BIND_ADDRESS` is not `127.0.0.1` with Caddy in front |
| Out of memory / restart loop | `t3.small` is tight. Move to `t3.medium` |
