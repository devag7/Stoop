-- Rate limits shared by every app instance, in Postgres.
--
-- Self-hosted Stoop keeps its counters in Valkey, or in memory when it runs
-- as one process. The hosted app runs as serverless functions: many short-
-- lived instances, no Valkey, and a counter in one instance's memory is a
-- counter the next request never sees. These are the limits that must hold
-- across instances: spending a workspace's AI budget, guessing at an API
-- token, an invitation or a setup link.
--
-- UNLOGGED: a crash forgets the counters, which costs at most one window of
-- leniency and saves a WAL write on every request. Not in the Drizzle schema:
-- nothing reads it except the function below. The app roles have no grant on
-- it, and RLS is enabled with no policy as a second wall.
--
-- One row per key, fixed window. The upsert serialises callers on that row,
-- so N concurrent hits at a limit of L allow exactly L.

CREATE UNLOGGED TABLE IF NOT EXISTS public.stoop_rate_limits (
  key text PRIMARY KEY,
  window_start timestamptz NOT NULL,
  hits integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE public.stoop_rate_limits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON TABLE public.stoop_rate_limits FROM PUBLIC;
--> statement-breakpoint
-- The app roles get table grants by default (0002's default privileges). Take
-- them back here, so the definer function below is the only way in and a
-- compromised app connection cannot read or reset anyone's counters.
DO $revoke$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stoop_app') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.stoop_rate_limits FROM stoop_app';
  END IF;
END
$revoke$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.stoop_rate_limit_hit(
  limit_key text,
  max_hits integer,
  window_seconds integer,
  at timestamptz DEFAULT now()
)
RETURNS TABLE (allowed boolean, retry_after integer)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  span interval := make_interval(secs => window_seconds);
  counted public.stoop_rate_limits;
BEGIN
  INSERT INTO public.stoop_rate_limits AS r (key, window_start, hits)
  VALUES (limit_key, at, 1)
  ON CONFLICT (key) DO UPDATE
     SET window_start = CASE WHEN r.window_start + span <= at THEN at ELSE r.window_start END,
         hits = CASE WHEN r.window_start + span <= at THEN 1 ELSE r.hits + 1 END
  RETURNING r.* INTO counted;

  -- Swept now and then rather than by a job, so this needs nothing else to run.
  IF random() < 0.01 THEN
    DELETE FROM public.stoop_rate_limits WHERE window_start < at - interval '1 day';
  END IF;

  allowed := counted.hits <= max_hits;
  retry_after := CASE
    WHEN allowed THEN 0
    ELSE greatest(1, ceil(extract(epoch FROM (counted.window_start + span - at)))::integer)
  END;
  RETURN NEXT;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.stoop_rate_limit_hit(text, integer, integer, timestamptz) FROM PUBLIC;
--> statement-breakpoint
-- Guarded like 0003's grants: a database without the app role (a bare test
-- database) still migrates.
DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stoop_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.stoop_rate_limit_hit(text, integer, integer, timestamptz) TO stoop_app';
  END IF;
END
$grant$;
