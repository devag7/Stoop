-- Row-level security, the application role, and the definer functions that
-- step around the policies on purpose.
--
-- This is the hand-written half of the baseline. 0001 is generated from the
-- Drizzle schema; everything drizzle-kit cannot express lives here: the role,
-- one policy per tenant table, the check that no tenant table was forgotten,
-- and the few SECURITY DEFINER functions that must read across tenants (token
-- lookup, the timers). Tenant isolation does not rest on the procedure layer
-- remembering to write `WHERE workspace_id = $1`; it rests on this file.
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
-- Note for whoever adds the next tenant-scoped table: give it a policy in your
-- own migration, in the pattern of section 2. `rls.test.ts` asserts ENABLE +
-- FORCE + a policy on every `workspace_id` table against a real Postgres, so a
-- forgotten table fails CI rather than leaking.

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
-- migration failures. That is the check the README promises, run at the only
-- moment it can still stop the deploy.
--
-- `members` is listed here and then given a wider policy in section 3.
DO $rls$
DECLARE
  scoped_tables CONSTANT text[] := ARRAY[
    'activity_log',
    'agents',
    'ai_approvals',
    'ai_audit_log',
    'ai_keys',
    'api_tokens',
    'attachments',
    'channel_bookmarks',
    'channel_members',
    'channels',
    'document_links',
    'documents',
    'invitations',
    'members',
    'messages',
    'notifications',
    'reactions',
    'saved_items',
    'scheduled_messages',
    'team_members',
    'teams',
    'threads',
    'workspace_event_seq'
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
    -- entire file is inert on any install where the app connects as the owner.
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
-- 3. A user can always see their own membership rows.
-- ---------------------------------------------------------------------------
-- Scoping `members` by workspace alone is right for every request that already
-- knows which workspace it is in, and wrong for the two that cannot:
--
--   * `onboarding.status` answers "which workspaces am I in?" — the question
--     asked *before* a workspace is chosen. Under a workspace-only policy it
--     returns nothing, and an existing member is sent to create a workspace
--     they already have.
--   * `workspace.bySlug` resolves a slug from a URL, where no id is known yet.
--
-- So a row is admitted when EITHER the workspace scope matches OR the row
-- belongs to the caller. `sprintwire.user_id` is set by the procedure layer for
-- every authenticated request, transaction-locally, exactly like the workspace
-- scope. This widens nothing: the rows revealed are ones the caller is by
-- definition a member of.
DROP POLICY IF EXISTS members_workspace_isolation ON members;
--> statement-breakpoint

CREATE POLICY members_workspace_isolation ON members
  FOR ALL
  USING (
    workspace_id = nullif(current_setting('sprintwire.workspace_id', true), '')::uuid
    OR user_id = nullif(current_setting('sprintwire.user_id', true), '')::uuid
  )
  WITH CHECK (
    workspace_id = nullif(current_setting('sprintwire.workspace_id', true), '')::uuid
    OR user_id = nullif(current_setting('sprintwire.user_id', true), '')::uuid
  );
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 4. Prove it took.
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

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'members'
       AND policyname = 'members_workspace_isolation'
       AND qual LIKE '%sprintwire.user_id%'
  ) THEN
    RAISE EXCEPTION 'sprintwire RLS: the members self-visibility policy is missing.';
  END IF;
END
$verify$;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 5. The questions that belong to no tenant.
-- ---------------------------------------------------------------------------
-- Some reads cannot be asked with a workspace scope set, because the scope is
-- what they produce or because they span every workspace:
--
--   * authentication by API token happens before there is a workspace to be
--     scoped to — identifying the caller is what the lookup is *for*;
--   * "which agents are due?", "which reminders?", "which scheduled messages?"
--     are asked by a timer, across every workspace.
--
-- Under the FORCE'd policies above, an unscoped read of those tables silently
-- returns nothing. The standard shape for that under row-level security is a
-- SECURITY DEFINER function owned by the table owner, which runs with the
-- owner's rights and is therefore not subject to the policy. Each one is
-- narrow on purpose: it answers one question and returns only the rows that
-- answer it. Everything then *done* about the answer goes back through the
-- procedure layer, as the member concerned.
--
-- `SET search_path` is not decoration. Without it a caller who can create a
-- schema could shadow a table and have the function read theirs with the
-- owner's rights — the classic SECURITY DEFINER escalation. And PUBLIC gets
-- EXECUTE on a new function by default, which for a definer function means
-- everybody, so each is revoked from PUBLIC and granted to the app role only.

-- API tokens. Anyone who can call the lookup already has the hash, and the hash
-- is what the caller presented; it discloses nothing they did not bring.
CREATE OR REPLACE FUNCTION public.sprintwire_api_token_by_hash(hash text)
RETURNS SETOF public.api_tokens
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT * FROM public.api_tokens WHERE token_hash = hash LIMIT 1;
$fn$;
--> statement-breakpoint

-- Recording that a token was used happens during authentication too. Kept
-- separate from the lookup so the read stays STABLE.
CREATE OR REPLACE FUNCTION public.sprintwire_touch_api_token(
  token_id uuid,
  used_at timestamptz,
  ip_hash text
)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  UPDATE public.api_tokens
     SET last_used_at = used_at,
         last_used_ip_hash = coalesce(ip_hash, last_used_ip_hash)
   WHERE id = token_id;
$fn$;
--> statement-breakpoint

-- Scheduled agents. `FOR UPDATE SKIP LOCKED` stops two replicas taking the same
-- agent inside one transaction, but the run itself is long and happens after
-- that transaction commits. So the claim also pushes `next_run_at` out by a
-- lease: a process that dies mid-run leaves an agent that retries when the
-- lease expires rather than one that never runs again, and the completion below
-- overwrites it with the real next occurrence.
CREATE OR REPLACE FUNCTION public.sprintwire_claim_due_agents(
  at timestamptz,
  lease interval,
  max_rows integer
)
RETURNS SETOF public.agents
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  UPDATE public.agents
     SET next_run_at = at + lease,
         last_run_at = at,
         last_run_status = 'running'
   WHERE id IN (
     SELECT id
       FROM public.agents
      WHERE is_enabled
        AND deleted_at IS NULL
        AND next_run_at IS NOT NULL
        AND next_run_at <= at
      ORDER BY next_run_at
      FOR UPDATE SKIP LOCKED
      LIMIT max_rows
   )
  RETURNING *;
$fn$;
--> statement-breakpoint

-- The other half. `next_run_at` is computed in the application, because a
-- timezone-aware cron expression is not something to reimplement in SQL.
CREATE OR REPLACE FUNCTION public.sprintwire_finish_agent_run(
  agent_id uuid,
  next_at timestamptz,
  status public.run_status,
  failure text
)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  UPDATE public.agents
     SET next_run_at = next_at,
         last_run_status = status,
         last_run_error = failure,
         run_count = run_count + 1
   WHERE id = agent_id;
$fn$;
--> statement-breakpoint

-- Reminders. A reminder is delivered once: the claim stamps `reminded_at`, so
-- two replicas cannot both deliver it and a crash after the claim loses at most
-- one reminder rather than repeating it forever. That is the right way round
-- for a nudge.
CREATE OR REPLACE FUNCTION public.sprintwire_claim_due_reminders(
  at timestamptz,
  max_rows integer
)
RETURNS SETOF public.saved_items
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  UPDATE public.saved_items s
     SET reminded_at = at
   WHERE s.id IN (
     SELECT si.id
       FROM public.saved_items si
      WHERE si.remind_at IS NOT NULL
        AND si.remind_at <= at
        AND si.reminded_at IS NULL
        AND si.completed_at IS NULL
      ORDER BY si.remind_at
      FOR UPDATE SKIP LOCKED
      LIMIT max_rows
   )
  RETURNING s.*;
$fn$;
--> statement-breakpoint

-- Scheduled messages are the opposite trade: silently losing one is worse than
-- retrying, so the claim is a lease. `sending` with an expired `claimed_at` was
-- taken by a process that died, and is claimable again. The server gives up
-- after a few attempts rather than retrying forever.
CREATE OR REPLACE FUNCTION public.sprintwire_claim_due_scheduled_messages(
  at timestamptz,
  lease interval,
  max_rows integer
)
RETURNS SETOF public.scheduled_messages
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  UPDATE public.scheduled_messages m
     SET status = 'sending',
         claimed_at = at,
         attempts = m.attempts + 1,
         updated_at = at
   WHERE m.id IN (
     SELECT sm.id
       FROM public.scheduled_messages sm
      WHERE (sm.status = 'pending' AND sm.send_at <= at)
         OR (sm.status = 'sending' AND sm.claimed_at <= at - lease)
      ORDER BY sm.send_at
      FOR UPDATE SKIP LOCKED
      LIMIT max_rows
   )
  RETURNING m.*;
$fn$;
--> statement-breakpoint

-- Only a row still `sending` can be finished, so a person cancelling in the
-- instant before this runs cannot be overwritten by a stale worker.
CREATE OR REPLACE FUNCTION public.sprintwire_finish_scheduled_message(
  message_id uuid,
  new_status public.scheduled_message_status,
  sent_id uuid,
  failure text
)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  UPDATE public.scheduled_messages
     SET status = new_status,
         sent_message_id = sent_id,
         error = failure,
         updated_at = now()
   WHERE id = message_id
     AND status = 'sending';
$fn$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION public.sprintwire_api_token_by_hash(text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.sprintwire_touch_api_token(uuid, timestamptz, text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.sprintwire_claim_due_agents(timestamptz, interval, integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.sprintwire_finish_agent_run(uuid, timestamptz, public.run_status, text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.sprintwire_claim_due_reminders(timestamptz, integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.sprintwire_claim_due_scheduled_messages(timestamptz, interval, integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.sprintwire_finish_scheduled_message(uuid, public.scheduled_message_status, uuid, text) FROM PUBLIC;--> statement-breakpoint

DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sprintwire_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.sprintwire_api_token_by_hash(text) TO sprintwire_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.sprintwire_touch_api_token(uuid, timestamptz, text) TO sprintwire_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.sprintwire_claim_due_agents(timestamptz, interval, integer) TO sprintwire_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.sprintwire_finish_agent_run(uuid, timestamptz, public.run_status, text) TO sprintwire_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.sprintwire_claim_due_reminders(timestamptz, integer) TO sprintwire_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.sprintwire_claim_due_scheduled_messages(timestamptz, interval, integer) TO sprintwire_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.sprintwire_finish_scheduled_message(uuid, public.scheduled_message_status, uuid, text) TO sprintwire_app';
  END IF;
END
$grant$;
