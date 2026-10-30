-- Profiles for Supabase Auth (GoTrue) accounts.
--
-- GoTrue owns sign-up, sign-in and passwords in the `auth` schema; Stoop keeps
-- its own profile in `public.users`, keyed by the same id. These functions keep
-- the two in step: a new account gets a profile, an email change is copied
-- across, and a deleted account leaves a soft-deleted profile behind (messages
-- still need an author) with its address freed for reuse.
--
-- The triggers on `auth.users` are not created here. In tests, and on a first
-- boot where the app migrates before GoTrue has created its tables, there is no
-- `auth.users` yet, and a migration that required it would fail. So this file
-- defines `stoop_install_auth_hooks()`, which creates the triggers when the
-- table exists and reports false when it does not, and the migration runner
-- (`src/migrate.ts`) calls it after every run. It is idempotent, so a wrong
-- boot order heals on the next boot.
--
-- No foreign key from `public.users.id` to `auth.users.id`: bots are users
-- with no account, and integration tests insert profiles directly.

CREATE OR REPLACE FUNCTION public.stoop_sync_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- The name comes from sign-up metadata, or the part of the address before
    -- the @. A conflict on the email (an existing profile under another id)
    -- raises, so GoTrue's insert fails rather than an account silently taking
    -- over somebody else's profile.
    INSERT INTO public.users (id, name, email, email_verified)
    VALUES (
      NEW.id,
      coalesce(
        nullif(btrim(NEW.raw_user_meta_data ->> 'name'), ''),
        nullif(split_part(coalesce(NEW.email, ''), '@', 1), ''),
        'Someone'
      ),
      lower(coalesce(NEW.email, NEW.id::text || '@no-email.invalid')),
      NEW.email_confirmed_at IS NOT NULL
    )
    ON CONFLICT (id) DO UPDATE
      SET email = excluded.email,
          email_verified = excluded.email_verified,
          deleted_at = NULL,
          updated_at = now();
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Only the address and whether it is confirmed. The name is the person's
    -- to change in Stoop, and a later metadata edit in GoTrue must not undo it.
    UPDATE public.users
       SET email = lower(coalesce(NEW.email, email)),
           email_verified = NEW.email_confirmed_at IS NOT NULL,
           updated_at = now()
     WHERE id = NEW.id;
    RETURN NEW;
  END IF;

  -- DELETE: keep the profile so past messages keep their author, and free the
  -- address so the same person can sign up again.
  UPDATE public.users
     SET deleted_at = coalesce(deleted_at, now()),
         email = id::text || '@deleted.invalid',
         updated_at = now()
   WHERE id = OLD.id;
  RETURN OLD;
END;
$fn$;
--> statement-breakpoint

-- Creates (or recreates) the three triggers when `auth.users` exists. Run by
-- the migration owner, never by the application, so it is not a definer
-- function and nobody else may execute it.
CREATE OR REPLACE FUNCTION public.stoop_install_auth_hooks()
RETURNS boolean
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF to_regclass('auth.users') IS NULL THEN
    RETURN false;
  END IF;

  EXECUTE 'DROP TRIGGER IF EXISTS stoop_auth_user_created ON auth.users';
  EXECUTE 'DROP TRIGGER IF EXISTS stoop_auth_user_updated ON auth.users';
  EXECUTE 'DROP TRIGGER IF EXISTS stoop_auth_user_deleted ON auth.users';

  EXECUTE 'CREATE TRIGGER stoop_auth_user_created AFTER INSERT ON auth.users '
       || 'FOR EACH ROW EXECUTE FUNCTION public.stoop_sync_auth_user()';
  EXECUTE 'CREATE TRIGGER stoop_auth_user_updated AFTER UPDATE OF email, email_confirmed_at ON auth.users '
       || 'FOR EACH ROW EXECUTE FUNCTION public.stoop_sync_auth_user()';
  EXECUTE 'CREATE TRIGGER stoop_auth_user_deleted AFTER DELETE ON auth.users '
       || 'FOR EACH ROW EXECUTE FUNCTION public.stoop_sync_auth_user()';

  RETURN true;
END;
$fn$;
--> statement-breakpoint

-- Whether a sign-in session is still live: not signed out, not expired, and
-- belonging to that user. The realtime gateway asks this when a socket opens,
-- so a session that was signed out cannot open new sockets even though its
-- access token has not expired yet. plpgsql, so it can be created before
-- `auth.sessions` exists; it answers false until it does.
CREATE OR REPLACE FUNCTION public.stoop_auth_session_alive(session_id uuid, user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  alive boolean;
BEGIN
  IF to_regclass('auth.sessions') IS NULL THEN
    RETURN false;
  END IF;
  EXECUTE 'SELECT EXISTS (SELECT 1 FROM auth.sessions s '
       || 'WHERE s.id = $1 AND s.user_id = $2 '
       || 'AND (s.not_after IS NULL OR s.not_after > now()))'
     INTO alive
    USING session_id, user_id;
  RETURN alive;
END;
$fn$;
--> statement-breakpoint

-- Whether anyone has an account yet. The first-owner setup route is open only
-- while this is false.
CREATE OR REPLACE FUNCTION public.stoop_has_human_users()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.users WHERE NOT is_bot AND deleted_at IS NULL);
$fn$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION public.stoop_sync_auth_user() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.stoop_install_auth_hooks() FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.stoop_auth_session_alive(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.stoop_has_human_users() FROM PUBLIC;--> statement-breakpoint

DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stoop_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.stoop_auth_session_alive(uuid, uuid) TO stoop_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.stoop_has_human_users() TO stoop_app';
  END IF;
END
$grant$;
