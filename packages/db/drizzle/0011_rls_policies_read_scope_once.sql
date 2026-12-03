-- Custom SQL migration file, put your code below! --

-- ---------------------------------------------------------------------------
-- Row-level security: read the request's scope once per statement, not once
-- per row.
-- ---------------------------------------------------------------------------
-- 0002 wrote every policy as
--
--   workspace_id = nullif(current_setting('stoop.workspace_id', true), '')::uuid
--
-- which Postgres may evaluate for every row it looks at. Wrapped in a scalar
-- sub-select it becomes an "initplan": computed once per statement and
-- compared as a constant, which also lets the planner use the workspace
-- indexes. The rows admitted are exactly the same; only the cost changes.
-- (Supabase's advisor, lint 0003 auth_rls_initplan, flagged all 23.)
--
-- ALTER POLICY changes the expressions in place, so no table is ever without
-- its policy, not even inside this transaction.

DO $rls$
DECLARE
  target text;
  scope CONSTANT text :=
    '(SELECT nullif(current_setting(''stoop.workspace_id'', true), '''')::uuid)';
BEGIN
  FOR target IN
    SELECT tablename FROM pg_policies
     WHERE schemaname = 'public'
       AND policyname = tablename || '_workspace_isolation'
       AND tablename <> 'members'
     ORDER BY tablename
  LOOP
    EXECUTE format(
      'ALTER POLICY %I ON public.%I USING (workspace_id = %s) WITH CHECK (workspace_id = %s)',
      target || '_workspace_isolation', target, scope, scope);
  END LOOP;
END
$rls$;
--> statement-breakpoint

-- `members` also admits the caller's own rows (0002 §3), unchanged in meaning.
ALTER POLICY members_workspace_isolation ON public.members
  USING (
    workspace_id = (SELECT nullif(current_setting('stoop.workspace_id', true), '')::uuid)
    OR user_id = (SELECT nullif(current_setting('stoop.user_id', true), '')::uuid)
  )
  WITH CHECK (
    workspace_id = (SELECT nullif(current_setting('stoop.workspace_id', true), '')::uuid)
    OR user_id = (SELECT nullif(current_setting('stoop.user_id', true), '')::uuid)
  );
--> statement-breakpoint

-- Prove it took: every tenant table still has RLS on, forced, and a policy,
-- and no policy still reads the setting outside a sub-select.
DO $verify$
DECLARE
  broken text[];
BEGIN
  SELECT array_agg(c.relname::text ORDER BY c.relname) INTO broken
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relkind = 'r'
     AND EXISTS (
       SELECT 1 FROM pg_attribute a
        WHERE a.attrelid = c.oid AND a.attname = 'workspace_id' AND a.attnum > 0
          AND NOT a.attisdropped
     )
     AND (
       NOT c.relrowsecurity
       OR NOT c.relforcerowsecurity
       OR NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)
     );
  IF broken IS NOT NULL THEN
    RAISE EXCEPTION 'stoop RLS: % ended up without ENABLE, FORCE, or a policy.', broken;
  END IF;

  SELECT array_agg(tablename::text ORDER BY tablename) INTO broken
    FROM pg_policies
   WHERE schemaname = 'public'
     AND policyname LIKE '%\_workspace\_isolation'
     AND (
       -- Postgres prints the wrapped form as `( SELECT (NULLIF(current_setting(…`;
       -- any other `current_setting(` is one still read per row.
       replace(qual, '( SELECT (NULLIF(current_setting(', '') LIKE '%current_setting(%'
       OR replace(with_check, '( SELECT (NULLIF(current_setting(', '') LIKE '%current_setting(%'
     );
  IF broken IS NOT NULL THEN
    RAISE EXCEPTION 'stoop RLS: policies on % still read the scope per row.', broken;
  END IF;

  IF (SELECT count(*) FROM pg_policies
       WHERE schemaname = 'public' AND policyname LIKE '%\_workspace\_isolation') < 23 THEN
    RAISE EXCEPTION 'stoop RLS: fewer workspace policies than the 23 that 0002 made.';
  END IF;
END
$verify$;
