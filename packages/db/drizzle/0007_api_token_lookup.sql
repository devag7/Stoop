-- Authentication has to happen before there is a workspace to be scoped to.
--
-- `api_tokens` carries `workspace_id`, so migration 0002 gave it the same
-- FORCE'd workspace-isolation policy every tenant table has. That policy reads
-- `sprintwire.workspace_id`, which is set by the choke point *after* the caller
-- has been identified — and identifying the caller is what this table is for.
-- So the lookup ran with no scope set, matched nothing, and every API token was
-- rejected as invalid. The entire token authentication path was dead against a
-- real database, and its only consumer is the MCP transport, which therefore
-- could never have connected.
--
-- Nothing caught it: the auth suite runs against a fake, the policy is correct
-- in isolation, and the one query it breaks is the one that cannot set a scope
-- first. It took spawning the real MCP binary against a real instance.
--
-- The fix is the standard shape for an authentication lookup under row-level
-- security: a SECURITY DEFINER function owned by the table owner, which runs
-- with the owner's rights and is therefore not subject to the policy. It is
-- narrow on purpose — it takes a digest and returns the single row that matches
-- it. Anyone who can call it already has the hash, and the hash is what the
-- caller presented; it discloses nothing they did not bring with them.
--
-- `SET search_path` is not decoration. Without it a caller who can create a
-- schema could shadow `api_tokens` and have the function read their table with
-- the owner's rights, which is the classic SECURITY DEFINER escalation.

CREATE OR REPLACE FUNCTION public.sprintwire_api_token_by_hash(hash text)
RETURNS SETOF public.api_tokens
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT * FROM public.api_tokens WHERE token_hash = hash LIMIT 1;
$fn$;--> statement-breakpoint

-- Recording that a token was used is blocked by the same policy for the same
-- reason: it happens during authentication, before a scope exists. Kept
-- separate from the lookup so the read stays STABLE and the write is the only
-- thing that needs VOLATILE.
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
$fn$;--> statement-breakpoint

-- PUBLIC gets EXECUTE on a new function by default, which for a SECURITY
-- DEFINER function means everybody. Revoked, then granted to the app role only.
REVOKE ALL ON FUNCTION public.sprintwire_api_token_by_hash(text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.sprintwire_touch_api_token(uuid, timestamptz, text) FROM PUBLIC;--> statement-breakpoint

DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sprintwire_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.sprintwire_api_token_by_hash(text) TO sprintwire_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.sprintwire_touch_api_token(uuid, timestamptz, text) TO sprintwire_app';
  END IF;
END
$grant$;
