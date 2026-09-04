-- The scheduler's own bookkeeping, which is outside tenancy by nature.
--
-- "Which agents are due?" spans every workspace, so it cannot be asked with a
-- workspace scope set — and `agents` carries `workspace_id`, so the FORCE'd
-- isolation policy from 0002 makes an unscoped read return nothing. Same shape
-- as the API token lookup in 0007, and the same fix: SECURITY DEFINER, narrow,
-- search_path pinned, EXECUTE granted only to the app role.
--
-- Everything the agent then *does* still goes through the procedure layer, as
-- the member named by `run_as_user_id`. What is privileged here is only the
-- question "whose turn is it", which belongs to no tenant.
--
-- ## Why claiming moves `next_run_at` forward
--
-- `FOR UPDATE SKIP LOCKED` stops two replicas taking the same agent inside one
-- transaction, but the run itself is long and happens after that transaction
-- commits. So the claim also pushes `next_run_at` out by a lease. A process
-- that dies mid-run leaves an agent that retries when the lease expires rather
-- than one that never runs again — and the completion below overwrites it with
-- the real next occurrence, so a healthy run never waits for the lease.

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
$fn$;--> statement-breakpoint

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
$fn$;--> statement-breakpoint

REVOKE ALL ON FUNCTION public.sprintwire_claim_due_agents(timestamptz, interval, integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.sprintwire_finish_agent_run(uuid, timestamptz, public.run_status, text) FROM PUBLIC;--> statement-breakpoint

DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sprintwire_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.sprintwire_claim_due_agents(timestamptz, interval, integer) TO sprintwire_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.sprintwire_finish_agent_run(uuid, timestamptz, public.run_status, text) TO sprintwire_app';
  END IF;
END
$grant$;
