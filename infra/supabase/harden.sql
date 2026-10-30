-- Stoop on Supabase — close the doors Supabase opens by default.
--
-- WHEN THIS RUNS: after every migration, in the hosted deploy workflow, as the
-- `postgres` role over the session pooler (port 5432). Idempotent: running it
-- twice changes nothing.
--
-- WHY: Supabase ships a REST and GraphQL "Data API" in front of the database,
-- reachable by anyone with the project's public anon key, and grants its
-- `anon`, `authenticated` and `service_role` roles access to everything created
-- in `public` by default. Stoop uses none of that — the app connects as its
-- own role, `stoop_api`, through the choke point. Left alone, though:
--
--   * `stoop_claim_due_agents`, `stoop_api_token_by_hash` and the
--     other SECURITY DEFINER functions would be callable at /rest/v1/rpc/…
--     by anyone holding the anon key — and they run as their owner, so row-
--     level security does not stop them;
--   * every table would be one policy mistake away from being readable over
--     REST, with RLS as the only thing in the way.
--
-- Turn the Data API off in the dashboard as well (Settings → API). This file
-- is the half that does not depend on someone remembering to click that.

\set ON_ERROR_STOP on

-- ---------------------------------------------------------------------------
-- 1. Supabase's API roles get nothing in `public`.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', api_role);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', api_role);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', api_role);
      EXECUTE format('REVOKE USAGE ON SCHEMA public FROM %I', api_role);

      -- And nothing created later, by the role that runs migrations.
      EXECUTE format(
        'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM %I',
        current_user, api_role);
      EXECUTE format(
        'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I',
        current_user, api_role);
      EXECUTE format(
        'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I',
        current_user, api_role);
    END IF;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- 2. The privileged functions are callable by the app and nobody else.
-- ---------------------------------------------------------------------------
-- The migrations already revoke these from PUBLIC; restated here because a
-- Supabase default privilege can re-grant them to the API roles directly,
-- which a revoke from PUBLIC does not touch.
--
-- Trigger functions (the profile sync on `auth.users`) are revoked and never
-- granted: only the trigger calls them, and a trigger needs no EXECUTE grant.
DO $$
DECLARE
  fn regprocedure;
  is_trigger boolean;
BEGIN
  FOR fn, is_trigger IN
    SELECT p.oid::regprocedure, p.prorettype = 'trigger'::regtype
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    IF NOT is_trigger THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO stoop_app', fn);
    END IF;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- 3. The app role can see extensions Supabase installs in `extensions`.
-- ---------------------------------------------------------------------------
-- Supabase pre-installs some extensions (pgcrypto among them) into a separate
-- `extensions` schema. The app's queries name `vector` and its operators
-- unqualified, so the schema has to be on the app role's search path wherever
-- an extension happens to live.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA extensions TO stoop_app';
    EXECUTE 'ALTER ROLE stoop_api SET search_path = public, extensions';
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- 4. Prove it, or fail the deploy.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  api_role text;
  leaked text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role);

    SELECT string_agg(p.oid::regprocedure::text, ', ') INTO leaked
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef
      AND has_function_privilege(api_role, p.oid, 'EXECUTE');
    IF leaked IS NOT NULL THEN
      RAISE EXCEPTION 'stoop: % can still execute privileged functions: %', api_role, leaked;
    END IF;

    SELECT string_agg(c.relname, ', ') INTO leaked
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')
      AND has_table_privilege(api_role, c.oid, 'SELECT, INSERT, UPDATE, DELETE');
    IF leaked IS NOT NULL THEN
      RAISE EXCEPTION 'stoop: % can still touch tables: %', api_role, leaked;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'stoop_api' AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'stoop: stoop_api bypasses row-level security.';
  END IF;
END
$$;

\echo 'stoop: Supabase hardening applied and verified.'
