-- A refused caller is never told to wait longer than the window.
--
-- `at` defaults to now(), the start of the caller's transaction. Under
-- contention a caller can start first, wait on the counter's row lock, and
-- then read a window that another caller opened after its own now(): the wait
-- came out a second longer than the window itself (61 s in a 60 s window,
-- caught by the "twenty instances at once" test). The count was always right;
-- only the advice was off, and it is now capped at the window's length.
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
    ELSE least(
      window_seconds,
      greatest(1, ceil(extract(epoch FROM (counted.window_start + span - at)))::integer)
    )
  END;
  RETURN NEXT;
END
$fn$;
