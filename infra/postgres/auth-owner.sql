-- Hand the sign-in server's tables back to its own role after a restore.
--
-- backup.sh dumps with --no-owner and restore.sh restores the same way, so
-- every restored object belongs to the role running the restore. GoTrue
-- connects as supabase_auth_admin and must own its `auth` schema to read its
-- tables and run its migrations; without this, sign-in breaks after a restore.
-- Run by restore.sh. Safe to run any time: it only changes owners, and does
-- nothing where there is no `auth` schema or no such role.

\set ON_ERROR_STOP on

DO $$
DECLARE
  r record;
BEGIN
  IF to_regnamespace('auth') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
    RETURN;
  END IF;

  EXECUTE 'ALTER SCHEMA auth OWNER TO supabase_auth_admin';

  -- Tables first: their own sequences (serial and identity columns) follow.
  FOR r IN
    SELECT c.oid::regclass AS name
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'auth' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO supabase_auth_admin', r.name);
  END LOOP;

  -- Sequences no column owns.
  FOR r IN
    SELECT c.oid::regclass AS name
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'auth' AND c.relkind = 'S'
       AND NOT EXISTS (
         SELECT 1 FROM pg_depend d
          WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i')
       )
  LOOP
    EXECUTE format('ALTER SEQUENCE %s OWNER TO supabase_auth_admin', r.name);
  END LOOP;

  FOR r IN
    SELECT p.oid::regprocedure AS name
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'auth'
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO supabase_auth_admin', r.name);
  END LOOP;

  -- Enums and domains (a table's own row type follows the table).
  FOR r IN
    SELECT t.oid::regtype AS name
      FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = 'auth' AND t.typtype IN ('e', 'd')
  LOOP
    EXECUTE format('ALTER TYPE %s OWNER TO supabase_auth_admin', r.name);
  END LOOP;
END
$$;
