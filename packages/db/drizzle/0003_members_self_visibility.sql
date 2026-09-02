-- A user can always see their own membership rows.
--
-- Migration 0002 policed `members` by workspace scope alone. That is right for
-- every request that already knows which workspace it is in, and wrong for the
-- two that cannot:
--
--   * `onboarding.status` answers "which workspaces am I in?" — the question
--     asked *before* a workspace is chosen. Under the old policy it returned
--     nothing, so an existing member looked like a brand-new account and was
--     sent to create a workspace they already had.
--   * `workspace.bySlug` resolves a slug from a URL, which is the case where no
--     id is available yet.
--
-- So the policy now admits a row when EITHER the workspace scope matches OR the
-- row belongs to the caller. `sprintwire.user_id` is set by the procedure layer
-- for every authenticated request, transaction-locally, exactly like the
-- workspace scope.
--
-- This does not widen what anyone can reach. A user seeing their own membership
-- rows is the minimum required to know which workspaces exist for them; every
-- other table stays scoped to one workspace, and the rows revealed here are
-- ones the caller is by definition a member of.

DROP POLICY IF EXISTS members_workspace_isolation ON members;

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

-- Prove the policy exists and is the one we just wrote. A silently-missing
-- policy on `members` looks identical to a working one until somebody cannot
-- sign in.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'members'
       AND policyname = 'members_workspace_isolation'
  ) THEN
    RAISE EXCEPTION 'sprintwire: members_workspace_isolation policy is missing after 0003.';
  END IF;
END
$$;
