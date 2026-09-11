# `@sprintwire/db`

The SprintWire data layer: the Drizzle schema, the migrations generated from it,
and the typed client every other package uses.

Nothing in this package knows about HTTP, sessions, or permissions. It exposes
tables and a connection. **Authorisation is the job of `@sprintwire/api` — the
single choke point described in PROJECT.md §4 — with row-level security in this
database as the backstop.**

---

## Layout

```
packages/db/
├── drizzle/                  # generated SQL migrations (committed)
├── drizzle.config.ts
└── src/
    ├── client.ts             # createDb() / createClient() / closeDb()
    ├── index.ts              # package entry — client + schema + types
    └── schema/
        ├── _shared.ts        # vector/tsvector/bytea custom types, id + timestamp helpers
        ├── enums.ts          # every pgEnum in one place
        ├── identity.ts       # orgs, workspaces, users, members, teams, invitations, better-auth
        ├── projects.ts       # projects, states, cycles, modules, labels, estimates, views
        ├── work-items.ts     # work items, sub-items, relations, assignees, labels
        ├── custom-fields.ts  # field definitions + values
        ├── intake.ts         # triage queue + automation rules
        ├── tracking.ts       # time entries + attachments
        ├── chat.ts           # channels, threads, messages, reactions, the unification edge
        ├── documents.ts      # Yjs documents + bidirectional links
        ├── goals.ts          # OKRs
        ├── forms.ts          # public intake forms
        ├── ai.ts             # agents, BYO keys, audit log
        ├── system.ts         # notifications, activity log, webhooks, API tokens
        ├── zod.ts            # drizzle-zod insert/select schemas — the API's source of truth
        └── index.ts          # barrel
```

---

## Prerequisites — Postgres extensions

The schema **will not migrate** onto a stock Postgres. Two extensions are
required before the first migration runs:

```sql
CREATE EXTENSION IF NOT EXISTS vector;    -- pgvector: the embedding column type
CREATE EXTENSION IF NOT EXISTS pg_trgm;   -- trigram fuzzy match for the command palette
```

`pgcrypto` is not needed — `gen_random_uuid()` is built into Postgres 13+.

The compose stack pins the `pgvector/pgvector:pg17` image, which ships the
extension binary but does not enable it. Enabling it is the job of the first
migration (below), so `infra/` only has to provide the right image. For an
external or managed Postgres, run the two statements once as a superuser before
`db:migrate` — a non-superuser role cannot `CREATE EXTENSION`.

### What the extensions are used for

| feature | requires | where |
|---|---|---|
| `embedding vector(1536)` + HNSW cosine indexes | `vector` | `work_items`, `messages`, `documents`, `projects` |
| `search_tsv tsvector` GENERATED columns + GIN | core Postgres | same four tables |
| fuzzy title match in the command palette | `pg_trgm` | added in the Phase 3 migration |

### tsvector: generated, not triggered

`search_tsv` is a `GENERATED ALWAYS AS (...) STORED` column. There is no trigger
and no application write path — Postgres recomputes it on every insert/update of
the source columns.

Two consequences worth knowing:

1. **The expression must be immutable.** Always the two-argument form,
   `to_tsvector('english', coalesce(col, ''))`. The one-argument form depends on
   `default_text_search_config` and Postgres rejects it in a generated column.
2. **Changing the expression is a table rewrite.** Dropping and re-adding the
   column on a large `messages` table takes an `ACCESS EXCLUSIVE` lock. Do it in
   a dedicated migration, never bundled with other changes.

### Embeddings

`embedding` is populated asynchronously by the BullMQ pipeline in
`@sprintwire/ai`; it is nullable and expected to be null on write. HNSW indexes
are declared with `vector_cosine_ops` — queries must use the `<=>` operator to
use them.

Rebuilding an HNSW index on a large table is expensive. If a bulk backfill is
needed, drop the index, backfill, then recreate it concurrently.

---

## Running migrations

```bash
pnpm --filter @sprintwire/db db:generate   # diff the schema -> ./drizzle/*.sql
pnpm --filter @sprintwire/db db:migrate    # apply pending migrations
pnpm --filter @sprintwire/db db:check      # detect collisions between branches
pnpm --filter @sprintwire/db db:studio     # browse the database
```

`DATABASE_URL` drives all of them:

```
postgres://sprintwire:<password>@localhost:5432/sprintwire
```

**Generated SQL is committed.** Review it before merging — `db:generate` will
happily emit a destructive column drop when a rename is what you meant. Rename
columns with a hand-edited migration (`pnpm db:generate:custom`) instead.

`drizzle-kit push` exists for local iteration only. It is never run against an
installed instance; the self-host upgrade path is
`docker compose pull && up -d`, which runs `db:migrate` on boot.

### Extensions and other hand-written SQL

drizzle-kit does not emit `CREATE EXTENSION`, row-level security policies, or
partitioning. Those live in custom migrations:

```bash
pnpm --filter @sprintwire/db db:generate:custom   # empty numbered .sql to fill in
```

Migration `0000` must be the extension migration. Nothing else applies without it.

---

## Seeding

```bash
pnpm --filter @sprintwire/db build
pnpm --filter @sprintwire/db seed
```

Creates two verified accounts — the workspace owner and a member, Ada Lovelace
(`ada@sprintwire.local`, same password), so there is somebody to message, call and
assign work to — an organization, a workspace, a project with the
default five-state workflow, labels, a Fibonacci estimate scale, 18 work items
across those states and priorities (with sub-items and relations), and one active
cycle — enough that opening the app shows a working board. Credentials are
printed at the end and come from `SEED_EMAIL` / `SEED_PASSWORD`, defaulting to
`dev@sprintwire.local` / `sprintwire-dev`.

Idempotent: every id is derived from a fixed string, so re-running updates the
same rows rather than duplicating them, and editing the data in `src/seed.ts` and
re-running shows the change.

It refuses to run when `NODE_ENV=production` unless `SEED_FORCE=1`. Writing a
publicly-known password onto a verified owner account of a live tenant is not a
mess to clean up, it is an open door.

---

## The tenancy rule

> **`workspace_id` is enforced by row-level security. Never by application code alone.**

Every tenant-scoped table carries a `workspace_id NOT NULL` with an index, and
every hot-path composite index leads with it. That is the performance half. The
correctness half is RLS:

```sql
ALTER TABLE work_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE work_items FORCE ROW LEVEL SECURITY;

CREATE POLICY work_items_tenant_isolation ON work_items
  USING (workspace_id = current_setting('sprintwire.workspace_id', true)::uuid);
```

The API layer opens each request's transaction with:

```sql
SET LOCAL sprintwire.workspace_id = '<uuid>';
```

`SET LOCAL` scopes the setting to the transaction, so a pooled connection can
never leak one tenant's scope into another request.

**Why both.** A `WHERE workspace_id = $1` that a developer forgets is a silent
cross-tenant data leak, and no code review catches every one of them forever. The
policy makes the failure mode "returns nothing" instead of "returns someone
else's board". Application filtering stays because RLS cannot use a composite
index prefix the planner never sees.

Three rules follow:

1. **The migration that adds a tenant-scoped table adds its policy.** A table
   without a policy is a bug, and CI asserts that every table carrying
   `workspace_id` has RLS enabled.
2. **The application role is not the owner and is not `BYPASSRLS`.** Migrations
   run as the owner; the API connects as `sprintwire_app`. `FORCE ROW LEVEL
   SECURITY` closes the owner-exempt hole for anything that does connect as owner.
3. **Background jobs set the scope too.** A BullMQ worker processing an embedding
   backfill opens its transaction the same way. There is no "trusted" path.

### Using it: `withWorkspaceScope`

Policies landed in `0002_row_level_security.sql`. Something has to set the
setting they read, and this is the only supported way:

```ts
import { withWorkspaceScope } from '@sprintwire/db';

const board = await withWorkspaceScope(db, ctx.workspace.id, (tx) =>
  tx.select().from(workItems).where(eq(workItems.projectId, projectId)),
);
```

It opens a transaction, runs `set_config('sprintwire.workspace_id', $1, true)`,
and hands the transaction to the callback. Every query inside must go through
that `tx` — one sent through the outer `db` runs on a different connection with
no scope and sees nothing. Writes need it too: the policy carries a `WITH CHECK`,
so an `INSERT` outside a scope fails rather than landing in the wrong tenant.

### The two ways RLS silently does nothing

Both are easy to ship and neither announces itself. They are why the section
above is a helper rather than a convention.

**1. The owner and superuser exemption.** RLS does not apply to a table's owner
unless `FORCE ROW LEVEL SECURITY` is also set, and it never applies to a
superuser or a role with `BYPASSRLS` — `FORCE` does not close that, nothing does.

This is not hypothetical here. `infra/postgres/init.sql` says the application
connects as `$POSTGRES_USER`, which owns the database, and the postgres image
creates that account as a **superuser**. Measured on a migrated database, two
workspaces with one work item each and no scope set:

```
owner (superuser, POSTGRES_USER)   superuser=true   bypassrls=false*  rows visible = 2
sprintwire_app member (non-owner)  superuser=false  bypassrls=false   rows visible = 0
```

Same data, same policies, same query. So the migration does two things: `FORCE`
on all 43 tables, and a `sprintwire_app` role (`NOLOGIN`, `NOSUPERUSER`,
`NOBYPASSRLS`) holding only DML. Give it a login identity and point the API at it:

```sql
CREATE ROLE sprintwire_api LOGIN PASSWORD '…' NOSUPERUSER NOBYPASSRLS IN ROLE sprintwire_app;
```

Spell out `NOSUPERUSER NOBYPASSRLS` on the login role even though
`sprintwire_app` already has them: those are role *attributes*, and attributes
are not inherited through role membership — only privileges are. Migrations keep
running as the owner, which is why `FORCE` matters.

<sub>\* a superuser bypasses RLS regardless of the `rolbypassrls` flag.</sub>

**2. The unset-setting raise.** `current_setting('sprintwire.workspace_id')` —
one argument — *raises* when the setting was never set. Inside a policy that
turns every unscoped query into an error instead of an empty result, and the
reflex fix is to set a session default, which fails open. The two-argument form
returns `NULL`, `workspace_id = NULL` is `NULL`, `NULL` is not `TRUE`, and the
row is filtered. Unscoped means "sees nothing", which is the correct direction to
fail.

A third trap lives in the application: the third argument to `set_config` is
`is_local`. With `true` the setting dies with the transaction. With `false` it
sticks to the *connection*, and under a pool that is a live cross-tenant leak —
request 1 scopes the connection to workspace A, returns it to the pool, and
request 2 for workspace B inherits A's scope. It surfaces as one customer seeing
another's board, intermittently, in proportion to load.
`withWorkspaceScope` exists so nobody has to remember the third argument.

`src/rls.test.ts` covers all three against a real Postgres, and asserts first
that the role it connects as is not a superuser, not `BYPASSRLS`, and not the
table owner — otherwise the whole suite would pass vacuously. With no database
reachable it **skips** with a message rather than passing.

### Not yet done: the API still has to adopt the helper

`0002` puts the policies in the database. Nothing in `@sprintwire/api` calls
`withWorkspaceScope` yet, and there is an ordering problem to solve before it
can, which is worth stating rather than discovering in staging.

`workspaceScoped` in `packages/api/src/trpc.ts` resolves membership by querying
`members` — and it does that *before* any scope exists, because the scope is what
the query is trying to establish. `members` carries `workspace_id` and is now
policed, so once the API connects as `sprintwire_app` that lookup returns zero
rows and every workspace request 404s.

The fix is to reverse the order, not to exempt `members`: open the transaction
scoped to the workspace id the request *claims*, then run the membership check
inside it. Claiming a workspace grants nothing on its own — the check still has
to find a `members` row for this user, and the policy has already narrowed the
table to that one workspace. Everything downstream then runs on the same
transaction. Measured on a seeded database, the same `count(*)` on `members`:

```
as the superuser owner (compose today)      1
as sprintwire_app, no scope                 0   <- every request 404s
as sprintwire_app, scope set first          1   <- the fix
```

So nothing breaks today, and that is the uncomfortable part: the API keeps
working only because it connects as a superuser, which is the same fact that
makes every policy in `0002` inert for it. The two are one problem. Switching the
API to `sprintwire_app` turns RLS on and breaks the membership lookup in the same
deploy, so the middleware change has to land with the credential change, not
after it.

### What is deliberately not protected

Six tables carry no `workspace_id` and are global by design: `users`, `sessions`,
`accounts` and `verifications` (better-auth reads them on the pre-workspace
sign-in path — a policy there is a chicken-and-egg deadlock), `organizations`
(the parent of `workspaces`, above the tenancy boundary), and `workspaces`
itself. `__drizzle_migrations` is migrator bookkeeping. The migration header
states the reasoning per table; `workspaces` is the judgement call and is argued
there rather than assumed.

---

Polymorphic columns (`custom_field_values.entity_id`, `attachments.entity_id`,
`document_links.target_id`, `notifications.entity_id`, `activity_log.entity_id`)
have no foreign key — the referenced table is chosen by a sibling `entity_type`
column. They still carry `workspace_id`, so RLS covers them; referential
integrity is the procedure layer's job, with a nightly reconciliation sweep as
the backstop.

---

## Conventions

- **Primary keys** are `uuid` with `gen_random_uuid()`. uuid v7 would be
  preferable (time-sortable, append-mostly B-tree inserts); adopting it means an
  extension or app-side generation, so it is deferred to one change in
  `primaryId()` in `_shared.ts`.
- **Timestamps** are `timestamptz` everywhere. `created_at`/`updated_at` on every
  table; `deleted_at` on everything a user can delete. Reads filter
  `deleted_at IS NULL`.
- **Every foreign key has an index.** Postgres does not create one, and an
  unindexed FK turns a parent delete into a sequential scan of the child table.
- **Hot paths get a composite index led by `workspace_id`**, then the column the
  UI actually filters on — `(workspace_id, project_id, state_id)` for a board,
  `(thread_id, created_at)` for a conversation.
- **Enums are `pgEnum`.** Adding a value is online; removing one is a type
  rewrite, so add rather than repurpose.
- **jsonb is for shapes that change faster than migrations do** — filter specs,
  automation triggers, form fields, AI context. Anything queried by a filter gets
  a GIN index. Anything joined on gets a real column instead.

---

## The one thing not to refactor

There is no `comments` table, and adding one is a breaking product change, not a
schema tidy-up.

A work item's comments and a channel's replies are the same rows in `messages`,
distinguished only by which `threads` row owns them:

```
threads.owner_type = 'channel'   -> a channel's main timeline
threads.owner_type = 'message'   -> a reply thread under a root message
threads.owner_type = 'work_item' -> what other trackers call "comments"
threads.owner_type = 'document'  -> inline discussion on a doc
```

Exactly one owner column is non-null, enforced by `threads_single_owner_ck`.
`work_item_message_links` then carries the graph edge in both directions —
`created_from` for "turn this message into a task, keep the thread as context",
`mentioned_in` for the live status chip.

That shared abstraction is the differentiator (PROJECT.md §16.10). A second
comment system would fork the object graph, and the search, inbox, and AI
retrieval layers would all have to learn about both halves.

---

## Usage

```ts
import { and, createDb, eq, workItems, type WorkItem } from '@sprintwire/db';

const db = createDb(process.env.DATABASE_URL!, { max: 20 });

const board: WorkItem[] = await db
  .select()
  .from(workItems)
  .where(and(eq(workItems.workspaceId, workspaceId), eq(workItems.projectId, projectId)));

// Relational reads are fully inferred from the schema.
const item = await db.query.workItems.findFirst({
  where: eq(workItems.id, id),
  with: { assignees: true, labels: true, state: true },
});
```

Validation schemas come from the same tables, so the API can never drift from the
database:

```ts
import { insertWorkItemSchema } from '@sprintwire/db';

export const createWorkItemInput = insertWorkItemSchema
  .omit({ id: true, workspaceId: true, sequence: true, embedding: true, aiContext: true })
  .extend({ assigneeIds: z.array(z.string().uuid()).default([]) });
```

`workspaceId` is omitted deliberately: it comes from the authenticated session,
never from the request body.
