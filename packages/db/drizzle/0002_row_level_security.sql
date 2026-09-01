-- Row-level security: the tenancy backstop promised by README "The tenancy rule".
--
-- Before this migration that promise was false. Every table carried
-- `workspace_id`, every hot index led with it, and not one row was actually
-- protected: there were zero policies in the database. Tenant isolation rested
-- entirely on the procedure layer remembering to write `WHERE workspace_id = $1`.
-- This migration makes the README true.
--
-- ===========================================================================
-- THE TWO WAYS AN RLS IMPLEMENTATION SILENTLY DOES NOTHING
-- ===========================================================================
--
-- 1. THE OWNER / SUPERUSER EXEMPTION.
--    RLS does not apply to a table's owner unless FORCE ROW LEVEL SECURITY is
--    also set, and it *never* applies to a superuser or to a role with
--    BYPASSRLS — FORCE does not close that hole, nothing does.
--
--    This matters here specifically. infra/postgres/init.sql says "The
--    application connects as $POSTGRES_USER, which owns the database", and the
--    postgres image creates $POSTGRES_USER as a SUPERUSER. So on a stock
--    SprintWire install every policy below would be bypassed on every query and
--    the whole file would be decoration.
--
--    Two things fix that, and both are needed:
--      a. FORCE ROW LEVEL SECURITY on every protected table (below), so an
--         ordinary owner connection is subject to the policy.
--      b. The application must connect as a role that is neither the table
--         owner nor a superuser. This migration creates `sprintwire_app`
--         (NOLOGIN, NOSUPERUSER, NOBYPASSRLS) with exactly the DML it needs and
--         nothing more. Give it a login identity at deploy time:
--
--           CREATE ROLE sprintwire_api LOGIN PASSWORD '…'
--             NOSUPERUSER NOBYPASSRLS IN ROLE sprintwire_app;
--
--         and point the API's DATABASE_URL at that role. Migrations keep running
--         as the owner. See README, "Tenancy".
--
--         Spell out NOSUPERUSER NOBYPASSRLS on the *login* role even though
--         `sprintwire_app` already has them. SUPERUSER and BYPASSRLS are role
--         attributes, and attributes are NOT inherited through role membership —
--         only privileges are. A login role that is a member of a locked-down
--         `sprintwire_app` but was itself created BYPASSRLS bypasses every policy
--         here, and nothing about the membership prevents it.
--
--    A test that checks isolation while connected as the owner or a superuser
--    passes vacuously. packages/db/src/rls.test.ts asserts up front that the
--    role it is using is not superuser, not BYPASSRLS, and not the table owner.
--
-- 2. THE UNSET-SETTING RAISE.
--    `current_setting('sprintwire.workspace_id')` — one argument — RAISES when
--    the setting has never been set in this session. Inside a policy that turns
--    every unscoped query into an error rather than an empty result, and the
--    usual reaction is to "fix" it by setting a default, which fails open.
--    The two-argument form `current_setting(name, true)` returns NULL instead,
--    `workspace_id = NULL` is NULL, and NULL is not TRUE, so the row is filtered.
--    Unscoped therefore means "sees nothing", which is the correct failure mode.
--
--    `nullif(…, '')` is layered on top: set_config with an empty string is a
--    plausible way for application code to try to "clear" the scope, and
--    `''::uuid` raises. nullif turns that into the same NULL, same empty result.
--
-- A third trap lives in the application, not here: `set_config(name, value,
-- true)` — the third argument `true` meaning transaction-local. Without it the
-- scope persists on the pooled connection and leaks into whatever request picks
-- that connection up next. That is what `withWorkspaceScope()` in
-- packages/db/src/scoped.ts exists to make unskippable.
--
-- ===========================================================================
-- WHAT IS NOT PROTECTED, AND WHY
-- ===========================================================================
--
-- Seven tables are deliberately left without RLS. Six of them carry no
-- `workspace_id` column at all, so there is nothing to key a policy on; they are
-- global by design, not by oversight.
--
--   users          A person is one row for the whole install and may be a member
--                  of many workspaces. Keying them to one workspace would break
--                  membership, and duplicating them per workspace would break
--                  sign-in. Exposure is limited to profile fields; who may read
--                  which user is the procedure layer's call.
--   sessions       better-auth authenticates the *session* before any workspace
--                  is known — the session row is what resolves
--                  `active_workspace_id` in the first place. A policy here would
--                  be a chicken-and-egg deadlock: no scope without a session, no
--                  session without a scope.
--   accounts       better-auth credential/OAuth links, keyed to a user, same
--                  argument as `sessions`. Read on the pre-workspace auth path.
--   verifications  Email-verification and password-reset tokens, looked up by an
--                  opaque identifier by an anonymous caller who has no workspace.
--   organizations  The parent of `workspaces`, one level *above* the tenancy
--                  boundary. It has no workspace to belong to.
--   workspaces     NOT in the task's exempt list, and the one genuine judgement
--                  call in this migration, so stated plainly: the workspace row
--                  IS the tenant. A policy would have to read
--                  `id = current_setting(...)` rather than `workspace_id = …`,
--                  and it would break the workspace switcher, which must list
--                  every workspace a user belongs to *before* any scope exists.
--                  Left global deliberately. What leaks is workspace name/slug/
--                  logo to an authenticated caller, and only through a procedure
--                  that asked for it; every row hanging off a workspace is
--                  protected. If that metadata is later judged sensitive, the fix
--                  is a `members`-subquery policy plus an explicit unscoped read
--                  path for the switcher — not this one-line policy.
--   __drizzle_migrations
--                  Migration bookkeeping owned by the migrator, written before
--                  any tenant exists. The app role's DML on it is revoked below.
--
-- Note for whoever adds the next tenant-scoped table: add it to the array in
-- this file's pattern in your own migration. The DO block below fails loudly if
-- a table carrying `workspace_id` is missing from the list, so a forgotten table
-- is a failed migration rather than a silent leak.

-- ---------------------------------------------------------------------------
-- 1. The application role.
-- ---------------------------------------------------------------------------
-- NOLOGIN on purpose: this is a privilege bundle, not a credential. An operator
-- grants it to a real login role (see the header) so no password ships in a
-- migration and rotating the credential never touches the grants.
--
-- If the migrating role cannot create roles — a managed Postgres where the
-- migration user is not superuser and lacks CREATEROLE — this raises a WARNING
-- and continues. The policies below still apply, and FORCE still subjects the
-- owner to them; what is lost is only the guarantee that the runtime connects as
-- a non-owner. That is an operator action, and the WARNING says so.
DO $role$
DECLARE
  may_create_roles boolean;
  am_superuser boolean;
BEGIN
  SELECT rolsuper, rolsuper OR rolcreaterole
    INTO am_superuser, may_create_roles
    FROM pg_roles
   WHERE rolname = current_user;

  IF NOT coalesce(may_create_roles, false) THEN
    RAISE WARNING USING
      MESSAGE = 'sprintwire: role "sprintwire_app" was not created.',
      DETAIL  = format(
        'The migrating role %I has neither SUPERUSER nor CREATEROLE.', current_user),
      HINT    = 'Create it by hand as a superuser, then grant it to the role the API '
                'connects as: CREATE ROLE sprintwire_app NOLOGIN NOSUPERUSER NOBYPASSRLS; '
                'GRANT USAGE ON SCHEMA public TO sprintwire_app; '
                'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO sprintwire_app; '
                'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO sprintwire_app; '
                'Until then the API must not connect as a superuser, or RLS is bypassed.';
    RETURN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sprintwire_app') THEN
    EXECUTE 'CREATE ROLE sprintwire_app '
            'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION INHERIT';
  ELSIF EXISTS (
    SELECT 1 FROM pg_roles
     WHERE rolname = 'sprintwire_app' AND (rolsuper OR rolbypassrls)
  ) THEN
    -- Someone created it with attributes that defeat the entire point. Only a
    -- superuser can take SUPERUSER or BYPASSRLS away, so say so if we cannot.
    IF am_superuser THEN
      EXECUTE 'ALTER ROLE sprintwire_app NOSUPERUSER NOBYPASSRLS';
    ELSE
      RAISE WARNING USING
        MESSAGE = 'sprintwire: role "sprintwire_app" has SUPERUSER or BYPASSRLS.',
        DETAIL  = 'Every policy in this migration is bypassed for that role.',
        HINT    = 'As a superuser: ALTER ROLE sprintwire_app NOSUPERUSER NOBYPASSRLS;';
    END IF;
  END IF;

  EXECUTE format('GRANT CONNECT ON DATABASE %I TO sprintwire_app', current_database());
  EXECUTE 'GRANT USAGE ON SCHEMA public TO sprintwire_app';

  -- DML only. No DDL, no ownership, no TRUNCATE (TRUNCATE ignores RLS policies
  -- entirely, so the application role must never hold it).
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO sprintwire_app';
  EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO sprintwire_app';

  -- The login role the application actually connects as, created by
  -- infra/postgres/init.sql before this migration runs. It holds no privileges
  -- of its own; everything it can do comes from this membership, so revoking
  -- the membership revokes its access entirely.
  --
  -- Membership carries privileges but NOT role attributes: sprintwire_api is
  -- created NOSUPERUSER NOBYPASSRLS for exactly that reason. A login role with
  -- either attribute would bypass every policy below while still looking like a
  -- constrained member of sprintwire_app.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sprintwire_api') THEN
    EXECUTE 'GRANT sprintwire_app TO sprintwire_api';
  ELSE
    RAISE NOTICE 'sprintwire: no "sprintwire_api" login role found. %',
      'Create one (see infra/postgres/init.sql) and connect as it — '
      'connecting as the database owner or a superuser bypasses every policy here.';
  END IF;

  -- The part people forget: without this, every table a future migration
  -- creates is invisible to the app role and the deploy breaks at runtime.
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public '
          'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO sprintwire_app';
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public '
          'GRANT USAGE, SELECT ON SEQUENCES TO sprintwire_app';

  -- Migration bookkeeping is not the application's business.
  IF EXISTS (
    SELECT 1 FROM pg_tables
     WHERE schemaname = 'public' AND tablename = '__drizzle_migrations'
  ) THEN
    EXECUTE 'REVOKE ALL ON TABLE public.__drizzle_migrations FROM sprintwire_app';
  END IF;
END
$role$;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. Enable, force, and police every tenant-scoped table.
-- ---------------------------------------------------------------------------
-- The list is written out rather than discovered, so it is reviewable in a diff.
-- It is then checked against the catalogue in both directions: a listed table
-- that does not carry `workspace_id` and an unlisted table that does are both
-- migration failures. That is the CI assertion the README promises, run at the
-- only moment it can still stop the deploy.
DO $rls$
DECLARE
  scoped_tables CONSTANT text[] := ARRAY[
    'activity_log',
    'agents',
    'ai_audit_log',
    'ai_keys',
    'api_tokens',
    'attachments',
    'automations',
    'channel_members',
    'channels',
    'custom_field_definitions',
    'custom_field_values',
    'cycles',
    'document_links',
    'documents',
    'estimate_points',
    'estimates',
    'form_submissions',
    'forms',
    'goal_targets',
    'goals',
    'intake_items',
    'invitations',
    'labels',
    'members',
    'messages',
    'modules',
    'notifications',
    'project_members',
    'projects',
    'reactions',
    'states',
    'team_members',
    'teams',
    'threads',
    'time_entries',
    'views',
    'webhooks',
    'work_item_assignees',
    'work_item_labels',
    'work_item_message_links',
    'work_item_modules',
    'work_item_relations',
    'work_items'
  ];
  offenders text[];
  target text;
BEGIN
  SELECT array_agg(t ORDER BY t) INTO offenders
    FROM unnest(scoped_tables) AS t
   WHERE NOT EXISTS (
     SELECT 1
       FROM information_schema.columns c
      WHERE c.table_schema = 'public'
        AND c.table_name = t
        AND c.column_name = 'workspace_id'
   );

  IF offenders IS NOT NULL THEN
    RAISE EXCEPTION
      'sprintwire RLS: listed table(s) % do not exist or have no workspace_id column.',
      offenders;
  END IF;

  SELECT array_agg(c.table_name::text ORDER BY c.table_name) INTO offenders
    FROM information_schema.columns c
    JOIN information_schema.tables tb
      ON tb.table_schema = c.table_schema
     AND tb.table_name = c.table_name
     AND tb.table_type = 'BASE TABLE'
   WHERE c.table_schema = 'public'
     AND c.column_name = 'workspace_id'
     AND NOT (c.table_name::text = ANY (scoped_tables));

  IF offenders IS NOT NULL THEN
    RAISE EXCEPTION
      'sprintwire RLS: table(s) % carry workspace_id but are not in this migration''s list.',
      offenders
      USING HINT = 'Every tenant-scoped table needs a policy. Add it, or state why not.';
  END IF;

  FOREACH target IN ARRAY scoped_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', target);

    -- The line that makes an owner connection obey the policy. Without it the
    -- entire file is inert on any install where the app connects as the owner,
    -- which is exactly what infra/postgres/init.sql sets up today.
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', target);

    EXECUTE format(
      'DROP POLICY IF EXISTS %I ON public.%I',
      target || '_workspace_isolation', target);

    -- FOR ALL covers SELECT/INSERT/UPDATE/DELETE. USING filters the rows a
    -- statement may read or touch; WITH CHECK filters the rows it may leave
    -- behind. Both are required: USING alone still lets an INSERT plant a row
    -- into another tenant, and lets an UPDATE move one out of this tenant.
    EXECUTE format(
      'CREATE POLICY %I ON public.%I'
      '  FOR ALL'
      '  TO PUBLIC'
      '  USING (workspace_id = nullif(current_setting(''sprintwire.workspace_id'', true), '''')::uuid)'
      '  WITH CHECK (workspace_id = nullif(current_setting(''sprintwire.workspace_id'', true), '''')::uuid)',
      target || '_workspace_isolation', target);
  END LOOP;
END
$rls$;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. Prove it took.
-- ---------------------------------------------------------------------------
-- ENABLE without FORCE, or a policy that failed to attach, both look like
-- success from the migration runner's point of view. Assert the end state
-- instead of assuming it, and assert the exempt tables were left alone so this
-- block also catches a future edit that quietly widens the blast radius.
DO $verify$
DECLARE
  exempt_tables CONSTANT text[] := ARRAY[
    'users', 'sessions', 'accounts', 'verifications', 'organizations', 'workspaces'
  ];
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
    RAISE EXCEPTION
      'sprintwire RLS: % ended up without ENABLE, FORCE, or a policy.', broken;
  END IF;

  SELECT array_agg(c.relname::text ORDER BY c.relname) INTO broken
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relkind = 'r'
     AND c.relname::text = ANY (exempt_tables)
     AND c.relrowsecurity;

  IF broken IS NOT NULL THEN
    RAISE EXCEPTION
      'sprintwire RLS: deliberately-global table(s) % had RLS enabled.', broken
      USING HINT = 'See the header of this migration for why each is exempt.';
  END IF;
END
$verify$;
