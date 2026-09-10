# SprintWire on Kubernetes

This chart deploys the **application**. Postgres, Valkey and object storage are
expected to already exist.

That is deliberate. `infra/docker-compose.yml` bundles all four because a
single-server install should be one command. A Kubernetes cluster almost always
has a managed Postgres already, and a chart that shipped its own would either be
ignored or — worse — used, putting a database holding real data inside a release
whose upgrade path is `helm upgrade`.

## What you need first

**Postgres 17 with pgvector**, and **two roles**, not one:

```sql
-- The owner. Runs migrations, which are DDL.
CREATE ROLE sprintwire LOGIN PASSWORD '…';
CREATE DATABASE sprintwire OWNER sprintwire;

-- The app. Neither the owner nor a superuser, which is the whole reason
-- row-level security applies to it at all — an owner connection bypasses
-- FORCE, and a superuser bypasses everything. Migration 0002 creates the
-- `sprintwire_app` group with exactly the DML it needs.
CREATE ROLE sprintwire_api LOGIN PASSWORD '…' NOSUPERUSER NOBYPASSRLS;
```

Spell out `NOSUPERUSER NOBYPASSRLS` on the login role even after migration 0002
adds it to `sprintwire_app`: those are role *attributes*, and attributes are not
inherited through membership — only privileges are. A login role created
`BYPASSRLS` bypasses every policy in the database, and nothing about its
membership stops it.

**Valkey or Redis 7+**, and an **S3-compatible bucket**.

## Install

```bash
helm install sprintwire ./infra/helm/sprintwire \
  --namespace sprintwire --create-namespace \
  --values my-values.yaml
```

A minimal `my-values.yaml`:

```yaml
publicUrl: https://sprintwire.example.com
image:
  tag: "v0.1.0"          # pin it; `latest` upgrades whenever a pod reschedules

ingress:
  enabled: true
  className: nginx
  host: sprintwire.example.com
  tls:
    enabled: true
    secretName: sprintwire-tls

storage:
  endpoint: https://s3.eu-west-1.amazonaws.com
  bucket: sprintwire-prod
  forcePathStyle: false   # true for MinIO, false for AWS S3

secrets:
  databaseUrl: postgres://sprintwire_api:…@postgres:5432/sprintwire
  migrationDatabaseUrl: postgres://sprintwire:…@postgres:5432/sprintwire
  valkeyUrl: redis://:…@valkey:6379/0
  s3AccessKeyId: …
  s3SecretAccessKey: …
  betterAuthSecret: "$(openssl rand -hex 32)"
  encryptionMasterKey: "$(openssl rand -hex 32)"
```

Every secret is required and none has a default. A default that works is a
default nobody changes, so the chart refuses to render without them rather than
generating one.

With sealed-secrets, External Secrets or a vault, set `existingSecret` to the
name of a Secret carrying those seven keys and leave `secrets` empty.

## The one that cannot be recovered

`ENCRYPTION_MASTER_KEY` seals every workspace's AI provider keys. It is **not**
in a database backup. Lose it or regenerate it and those keys are permanently
undecryptable — they can only be re-entered by hand, workspace by workspace.

The Secret this chart writes carries `helm.sh/resource-policy: keep` so
`helm uninstall` leaves it behind. Back it up somewhere else as well.

This is also why the chart does not generate secrets with `randAlphaNum`: that
regenerates on every `helm upgrade`, and for this key that is a data-loss event
dressed as a routine deploy.

## Migrations

A `pre-install,pre-upgrade` hook Job, running as the **owner** role.

A hook rather than an init container: an init container runs once per pod, so a
three-replica rollout races three migrators. `runMigrations` takes an advisory
lock and would survive it, but that lock exists for the two-servers-booting case
rather than as a scheduling strategy.

`backoffLimit: 0` — a failed migration stops the release instead of retrying
against a database it has already half-changed.

## Scheduled agents

They run inside the app process, and the claim is atomic: an agent is taken
exactly once however many replicas run. So `scheduler.enabled` is a **cost**
switch, not a correctness one.

`scheduler.dedicatedReplica: true` runs one extra pod with the scheduler on and
turns it off on the web pods, which keeps model spend on a single machine. The
Service selects web pods only, so the scheduler pod never also takes traffic.

## Checking it actually works

`/api/health` reports database and storage separately and stays `200` while
degraded, so read the body:

```bash
kubectl exec deploy/sprintwire -- wget -qO- http://localhost:3000/api/health
{"status":"ok","database":"ok","storage":"ok"}
```

A `200` alone is not enough. The release pipeline's smoke test was written after
an image passed a status-only check and could not reach object storage.

## Upgrading

```bash
helm upgrade sprintwire ./infra/helm/sprintwire --values my-values.yaml
```

Migrations run first, then the rollout. Roll back the release with
`helm rollback`, but note that a migration is not rolled back with it — the
schema only moves forward, which is why the migration job stops the release on
failure rather than letting a half-migrated database meet new pods.

## Not yet in this chart

Horizontal autoscaling, a PodDisruptionBudget, and NetworkPolicies. All three
depend on cluster specifics — a metrics stack, an ingress topology, a CNI — and
a default that guesses wrong is worse than an absent one you notice.
