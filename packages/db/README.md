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
