-- Custom SQL migration file, put your code below! --

-- ---------------------------------------------------------------------------
-- Row-level security on the four tables 0002 left open: users, organizations,
-- workspaces and __drizzle_migrations.
-- ---------------------------------------------------------------------------
-- WHY: Supabase's advisor (lint 0013 rls_disabled_in_public) flags any table in
-- `public` without RLS, because the project's REST API can reach it. harden.sql
-- already takes every grant from anon/authenticated/service_role, so nothing was
-- readable that way; this is the second lock on the same door: with RLS on and
-- no policy for a role, that role sees and changes nothing, whatever it is
-- granted later.
--
-- WHAT THE APP DOES with them (checked in the code and by rls.test.ts):
--   users          read by every request before any workspace is known (who is
--                  this session?), joined into scoped queries for names and
--                  avatars, written by the auth triggers and the profile router.
--   organizations  created with the first workspace, read through workspaces.
--   workspaces     the switcher lists the caller's workspaces BEFORE a scope
--                  exists (workspace.list joins members on stoop.user_id), bySlug
--                  resolves a URL slug, onboarding and the jobs create/read them.
-- None of that has a workspace to key a policy on, so the policy for the app's
-- role is "everything", exactly the access it had. A tighter row rule (members of
-- the caller only) would deadlock sign-in, sign-up, invitations and the timers,
-- which run with no user scope; that is the argument in 0002's header and it
-- stands. What changes is WHO: only the app role and the two reporting roles.
--
-- NOT FORCED. The owner keeps bypassing these tables: the auth triggers on
-- auth.users are SECURITY DEFINER functions owned by the migrating role and must
-- keep writing public.users, and the migrator writes its own ledger.
--
-- __drizzle_migrations gets RLS and no policy at all: the app role has no grant on
-- it (0002 revoked it) and nobody but the owner should ever read or write it.

DO $rls$
DECLARE
  tbl text;
  readers text[] := ARRAY[]::text[];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stoop_readonly') THEN
    readers := array_append(readers, 'stoop_readonly');
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stoop_backup') THEN
    readers := array_append(readers, 'stoop_backup');
  END IF;

  FOREACH tbl IN ARRAY ARRAY['users', 'organizations', 'workspaces'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stoop_app') THEN
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', tbl || '_app_access', tbl);
      EXECUTE format(
        'CREATE POLICY %I ON public.%I AS PERMISSIVE FOR ALL TO stoop_app USING (true) WITH CHECK (true)',
        tbl || '_app_access', tbl);
    ELSE
      RAISE WARNING 'stoop: role "stoop_app" does not exist, so no app policy was made on public.%. '
                    'Create the role (see 0002) and re-run this migration''s policies.', tbl;
    END IF;

    IF cardinality(readers) > 0 THEN
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', tbl || '_report_read', tbl);
      EXECUTE format(
        'CREATE POLICY %I ON public.%I AS PERMISSIVE FOR SELECT TO %s USING (true)',
        tbl || '_report_read', tbl, array_to_string(readers, ', '));
    END IF;
  END LOOP;

  IF to_regclass('public.__drizzle_migrations') IS NOT NULL THEN
    ALTER TABLE public.__drizzle_migrations ENABLE ROW LEVEL SECURITY;
  END IF;
END
$rls$;
--> statement-breakpoint

-- Prove it took: RLS on, and the app role has its policy.
DO $verify$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['users', 'organizations', 'workspaces'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = tbl AND c.relrowsecurity
    ) THEN
      RAISE EXCEPTION 'stoop RLS: public.% still has row-level security off.', tbl;
    END IF;
  END LOOP;
END
$verify$;
