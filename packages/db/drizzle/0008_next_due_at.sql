-- When the next due job falls, for the hosted clock.
--
-- Self-hosted Stoop runs its due jobs on timers in its own process. The
-- hosted app has no long-lived process: a Durable Object on the edge (the
-- Ticker) calls `/api/internal/tick`, and sleeps until the time this returns
-- (clamped to 1–60 seconds). So it must name the earliest moment any claim
-- function would hand out work, by the same conditions those functions use
-- (migration 0004):
--   * a reminder that is set, not yet sent and not done;
--   * a scheduled message still pending, at its send time;
--   * a scheduled message stuck in `sending`, when its lease runs out;
--   * an enabled scheduled agent, at its next run.
-- Each family only when its switch is on (DUE_JOBS_ENABLED,
-- AGENT_SCHEDULER_ENABLED), so a job that is off never keeps the clock awake.
-- Null when nothing is waiting at all. Across every workspace, which no
-- tenant can see, hence SECURITY DEFINER; it returns a time and nothing else.

CREATE OR REPLACE FUNCTION public.stoop_next_due_at(
  include_jobs boolean,
  include_agents boolean,
  sending_lease interval
)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT min(due) FROM (
    SELECT min(si.remind_at) AS due
      FROM public.saved_items si
     WHERE include_jobs
       AND si.remind_at IS NOT NULL
       AND si.reminded_at IS NULL
       AND si.completed_at IS NULL
    UNION ALL
    SELECT min(sm.send_at)
      FROM public.scheduled_messages sm
     WHERE include_jobs
       AND sm.status = 'pending'
    UNION ALL
    SELECT min(sm.claimed_at + sending_lease)
      FROM public.scheduled_messages sm
     WHERE include_jobs
       AND sm.status = 'sending'
    UNION ALL
    SELECT min(a.next_run_at)
      FROM public.agents a
     WHERE include_agents
       AND a.is_enabled
       AND a.deleted_at IS NULL
       AND a.next_run_at IS NOT NULL
  ) waiting;
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.stoop_next_due_at(boolean, boolean, interval) FROM PUBLIC;
--> statement-breakpoint
DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stoop_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.stoop_next_due_at(boolean, boolean, interval) TO stoop_app';
  END IF;
END
$grant$;
