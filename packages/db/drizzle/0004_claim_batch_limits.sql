-- The three claim functions hand out at most `max_rows`, as they always said.
--
-- They were written as `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED
-- LIMIT max_rows)`. Postgres may plan that as a nested-loop semi-join that runs
-- the subquery again for every row it scans. On a re-run, a row the update has
-- already changed drops out of the pick and the next due row takes its place,
-- so the update claims more than the limit. Seen four runs in a row in
-- `due-jobs.integration.test.ts` (three reminders claimed from a batch of two),
-- with EXPLAIN showing exactly that plan, on a test database whose statistics
-- made it the cheap one. Once autovacuum re-analyzed the table the planner
-- chose a hash join and the old code passed again, which is the point: whether
-- the limit held depended on table statistics.
--
-- A MATERIALIZED CTE is evaluated exactly once, so the rows picked are the rows
-- updated. The tie-break on `id` makes the pick deterministic as well.
-- CREATE OR REPLACE keeps each function's owner and grants.

CREATE OR REPLACE FUNCTION public.stoop_claim_due_agents(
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
  WITH picked AS MATERIALIZED (
    SELECT a.id
      FROM public.agents a
     WHERE a.is_enabled
       AND a.deleted_at IS NULL
       AND a.next_run_at IS NOT NULL
       AND a.next_run_at <= at
     ORDER BY a.next_run_at, a.id
     FOR UPDATE SKIP LOCKED
     LIMIT max_rows
  )
  UPDATE public.agents t
     SET next_run_at = at + lease,
         last_run_at = at,
         last_run_status = 'running'
    FROM picked
   WHERE t.id = picked.id
  RETURNING t.*;
$fn$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.stoop_claim_due_reminders(
  at timestamptz,
  max_rows integer
)
RETURNS SETOF public.saved_items
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  WITH picked AS MATERIALIZED (
    SELECT si.id
      FROM public.saved_items si
     WHERE si.remind_at IS NOT NULL
       AND si.remind_at <= at
       AND si.reminded_at IS NULL
       AND si.completed_at IS NULL
     ORDER BY si.remind_at, si.id
     FOR UPDATE SKIP LOCKED
     LIMIT max_rows
  )
  UPDATE public.saved_items s
     SET reminded_at = at
    FROM picked
   WHERE s.id = picked.id
  RETURNING s.*;
$fn$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.stoop_claim_due_scheduled_messages(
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
  WITH picked AS MATERIALIZED (
    SELECT sm.id
      FROM public.scheduled_messages sm
     WHERE (sm.status = 'pending' AND sm.send_at <= at)
        OR (sm.status = 'sending' AND sm.claimed_at <= at - lease)
     ORDER BY sm.send_at, sm.id
     FOR UPDATE SKIP LOCKED
     LIMIT max_rows
  )
  UPDATE public.scheduled_messages m
     SET status = 'sending',
         claimed_at = at,
         attempts = m.attempts + 1,
         updated_at = at
    FROM picked
   WHERE m.id = picked.id
  RETURNING m.*;
$fn$;
