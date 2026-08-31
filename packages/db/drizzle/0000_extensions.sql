-- Extensions and shared database objects.
--
-- This migration must run first. drizzle-kit does not emit CREATE EXTENSION,
-- and every subsequent migration depends on these types existing: vector
-- columns, trigram indexes, and gen_random_uuid() all fail without them.
--
-- Safe to re-run: every statement is IF NOT EXISTS.

-- pgvector — embedding columns and HNSW indexes for semantic search.
CREATE EXTENSION IF NOT EXISTS "vector";

-- Trigram matching — fuzzy title search and ILIKE acceleration.
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- gen_random_uuid() and digest(), used for primary keys and content hashes.
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Accent-insensitive search, so "Jose" matches "José".
CREATE EXTENSION IF NOT EXISTS "unaccent";

-- GIN over scalar types, for composite (workspace_id, tsvector) indexes.
CREATE EXTENSION IF NOT EXISTS "btree_gin";

--> statement-breakpoint

-- Full-text search configuration.
--
-- Wraps the English dictionary with unaccent so search behaves the same for
-- users who type accents and users who do not. Created only if absent, since
-- CREATE TEXT SEARCH CONFIGURATION has no IF NOT EXISTS form.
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
