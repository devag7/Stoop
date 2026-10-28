-- Stoop — what GoTrue (Supabase Auth) needs before it can start.
--
-- WHEN THIS RUNS: once, by the postgres image's entrypoint, on an EMPTY data
-- directory, after init.sql (it is mounted as 20-auth.sql, in the e2e stack
-- too). CI's test job runs it with psql. On an existing volume it never runs on its
-- own; apply it once by hand, from infra/:
--     set -a; . ./.env; set +a
--     docker compose exec -T -e AUTH_DB_PASSWORD postgres \
--       psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" < postgres/auth-init.sql
-- Every statement is guarded, so a second run is harmless.
--
-- NOT for hosted Supabase: there the `auth` schema and its roles already exist.
--
-- What GoTrue needs, found by running the pinned image against plain Postgres:
--   * a login role of its own, which owns the `auth` schema and keeps
--     `search_path = auth`; GoTrue runs its own migrations there on start;
--   * a role named `postgres`, because those migrations `GRANT ... TO postgres`.
--     A self-hosted database is owned by `stoop`, so that role may not exist;
--     it is created here with NOLOGIN, since nothing ever connects as it.

\set ON_ERROR_STOP on
SET client_min_messages = warning;

\getenv auth_password AUTH_DB_PASSWORD

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN
    CREATE ROLE postgres NOLOGIN;
  END IF;
END
$$;

-- `\gexec` rather than a DO block, for the same reason as in init.sql: psql does
-- not substitute `:vars` inside dollar-quoted bodies, and this keeps the
-- password out of the server log.
SELECT format(
  'CREATE ROLE supabase_auth_admin LOGIN PASSWORD %L '
  'NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION NOINHERIT',
  :'auth_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin')
  AND nullif(:'auth_password', '') IS NOT NULL
\gexec

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
    RAISE EXCEPTION 'AUTH_DB_PASSWORD is not set, so the sign-in role was not created. '
      'Set it in .env (install.sh generates one) and run this file again.';
  END IF;

  EXECUTE format('GRANT CONNECT ON DATABASE %I TO supabase_auth_admin', current_database());
END
$$;

CREATE SCHEMA IF NOT EXISTS auth AUTHORIZATION supabase_auth_admin;
ALTER ROLE supabase_auth_admin SET search_path = auth;
