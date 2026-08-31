-- SprintWire — first-boot database initialisation.
--
-- WHEN THIS RUNS: exactly once, by the postgres image's entrypoint, against an
-- EMPTY data directory, connected to $POSTGRES_DB as $POSTGRES_USER.
--
-- WHEN IT DOES NOT RUN: every other time. Editing this file has no effect on an
-- existing volume. To apply a change to a live install you must either run the
-- statement by hand:
--     docker compose exec -T postgres psql -U sprintwire -d sprintwire
-- or destroy the volume, which destroys your data. Prefer the former.
--
-- Everything here is IF NOT EXISTS so a manual re-run is harmless.
--
-- Table and index creation deliberately lives in Drizzle migrations
-- (packages/db), not here. This file is only for things migrations cannot do
-- because they require elevated privileges.

\set ON_ERROR_STOP on

-- ---------------------------------------------------------------------------
-- Extensions
-- ---------------------------------------------------------------------------

-- pgvector — embeddings for grounded retrieval (PROJECT.md §7). Lives in the
-- same database on purpose: a dedicated vector store would be a fifth
-- container, and §13 forbids that.
CREATE EXTENSION IF NOT EXISTS vector;

-- pg_trgm — trigram similarity. Powers fuzzy title matching, the command
-- palette, and "did you mean" lookups, and backs GIN indexes on ILIKE queries.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- pgcrypto — gen_random_bytes() and digest() for server-side token hashing.
-- (Primary keys use application-generated IDs, not gen_random_uuid().)
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- unaccent — makes full-text search treat "Jose" and "José" as the same word.
-- Postgres FTS is the search engine until a workspace opts into Typesense.
CREATE EXTENSION IF NOT EXISTS unaccent;

-- btree_gin — lets one GIN index cover a tsvector/trgm column *and* a scalar
-- like workspace_id, so tenant-scoped search stays a single index scan.
CREATE EXTENSION IF NOT EXISTS btree_gin;

-- ---------------------------------------------------------------------------
-- Text search configuration
-- ---------------------------------------------------------------------------
-- A configuration that folds accents before stemming. Referenced by name from
-- the Drizzle schema so search behaviour is identical on every install.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_ts_config WHERE cfgname = 'sprintwire_english'
  ) THEN
    CREATE TEXT SEARCH CONFIGURATION sprintwire_english (COPY = english);
    ALTER TEXT SEARCH CONFIGURATION sprintwire_english
      ALTER MAPPING FOR hword, hword_part, word
      WITH unaccent, english_stem;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- Roles
-- ---------------------------------------------------------------------------
-- The application connects as $POSTGRES_USER, which owns the database. These
-- two extra roles exist so you never have to hand out that account.
--
-- Neither role has a password, and pg_hba requires scram authentication for
-- every host connection. A passwordless role therefore CANNOT log in — it is
-- inert until an operator deliberately sets a password:
--
--     ALTER ROLE sprintwire_readonly WITH PASSWORD 'choose-something-strong';
--
-- That is intentional: creating them now means the grants are already correct
-- when you need them, without shipping a live credential in a public file.

-- Read-only: dashboards, ad-hoc analytics, an external BI tool.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sprintwire_readonly') THEN
    CREATE ROLE sprintwire_readonly NOLOGIN;
  END IF;
END
$$;

-- Backup: same read access, but a separate identity so backup activity is
-- distinguishable from a human in pg_stat_activity and the audit log.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sprintwire_backup') THEN
    CREATE ROLE sprintwire_backup NOLOGIN;
  END IF;
END
$$;

-- GRANT CONNECT needs a literal database name, and the name is chosen by
-- POSTGRES_DB at runtime — so build the statement from current_database().
DO $$
BEGIN
  EXECUTE format(
    'GRANT CONNECT ON DATABASE %I TO sprintwire_readonly, sprintwire_backup',
    current_database()
  );
END
$$;

GRANT USAGE ON SCHEMA public TO sprintwire_readonly, sprintwire_backup;

-- Existing objects (none yet on first boot, but correct if re-run later).
GRANT SELECT ON ALL TABLES IN SCHEMA public
  TO sprintwire_readonly, sprintwire_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public
  TO sprintwire_readonly, sprintwire_backup;

-- Future objects — this is the part that matters. Without it, every table a
-- migration creates tomorrow would be invisible to these roles.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON TABLES TO sprintwire_readonly, sprintwire_backup;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON SEQUENCES TO sprintwire_readonly, sprintwire_backup;

-- ---------------------------------------------------------------------------
-- Hardening
-- ---------------------------------------------------------------------------
-- Postgres 15+ already removes CREATE on public from PUBLIC; this is explicit
-- so the intent survives a future base-image change.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
