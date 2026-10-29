-- Every sign-in account has a Stoop profile, even one created before the
-- profile triggers were bound.
--
-- The triggers (migration 0003) are bound by `stoop_install_auth_hooks()`
-- after every migration run, because GoTrue may create `auth.users` after the
-- app first migrates. An account made in that window (or while the triggers
-- were missing for any other reason, a restore say) has no `users` row, and
-- the app refuses a session with no profile: that person could never sign in.
-- So the installer now also creates the missing profiles, the same way the
-- insert trigger would. An account whose address another profile already
-- holds is left alone, as the trigger would refuse it.
--
-- CREATE OR REPLACE keeps the function's owner and its grants (none: only the
-- migration runner calls it).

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

  -- Dynamic, like the triggers: `auth.users` need not exist when this is created.
  EXECUTE $backfill$
    INSERT INTO public.users (id, name, email, email_verified)
    SELECT u.id,
           coalesce(
             nullif(btrim(u.raw_user_meta_data ->> 'name'), ''),
             nullif(split_part(coalesce(u.email, ''), '@', 1), ''),
             'Someone'
           ),
           lower(coalesce(u.email, u.id::text || '@no-email.invalid')),
           u.email_confirmed_at IS NOT NULL
      FROM auth.users u
     WHERE NOT EXISTS (SELECT 1 FROM public.users p WHERE p.id = u.id)
    ON CONFLICT DO NOTHING
  $backfill$;

  RETURN true;
END;
$fn$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION public.stoop_install_auth_hooks() FROM PUBLIC;
