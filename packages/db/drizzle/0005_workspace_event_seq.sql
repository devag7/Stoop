-- The per-workspace write counter that orders live updates.
--
-- Every mutation that emits a realtime event bumps this row inside its own
-- transaction, and the number it gets is stamped on the events it publishes.
-- Clients use it as a fence: an event at or below the highest seq they have
-- applied is the echo of their own optimistic update, and a query result that
-- observed a lower one is stale and gets refetched instead of rendered. That is
-- what "a client never sees a stale read after its own write" reduces to.
--
-- A sequence would not do. `nextval()` does not lock and does not roll back, so
-- two transactions can take 4 and 5 and commit in the other order — a
-- subscriber trusting the numbering would apply them backwards. Updating a row
-- takes a lock Postgres holds until commit, which makes this numbering commit
-- ordering rather than merely allocation ordering.
--
-- The cost is that writes within one workspace serialise here. The procedure
-- layer bumps it as the last thing before commit so the lock is held for the
-- shortest possible window, and this is the first row to look at if a workspace
-- ever feels slow under concurrent writing.

CREATE TABLE "workspace_event_seq" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"seq" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint

ALTER TABLE "workspace_event_seq"
  ADD CONSTRAINT "workspace_event_seq_workspace_id_workspaces_id_fk"
  FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id")
  ON DELETE cascade ON UPDATE no action;--> statement-breakpoint

-- Row-level security, on the same terms as every other tenant-scoped table.
--
-- Migration 0002 raises if a table carries `workspace_id` and has no policy,
-- and that rule is not a formality here: the counter tells you how much has
-- happened in a workspace, which is not a fact a non-member should be able to
-- read. FORCE so the policy also binds the owner connection — without it this
-- file is inert on any install where the app connects as the database owner.
ALTER TABLE "workspace_event_seq" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workspace_event_seq" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

DROP POLICY IF EXISTS workspace_event_seq_workspace_isolation ON workspace_event_seq;--> statement-breakpoint

CREATE POLICY workspace_event_seq_workspace_isolation ON workspace_event_seq
  FOR ALL
  TO PUBLIC
  USING (workspace_id = nullif(current_setting('sprintwire.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = nullif(current_setting('sprintwire.workspace_id', true), '')::uuid);--> statement-breakpoint

-- 0002 set default privileges for `sprintwire_app`, which should cover a table
-- created afterwards by the same owner. Stated explicitly anyway: default
-- privileges are specific to the role that set them, and an install whose
-- migrations ran as a different owner would otherwise reach a counter it cannot
-- write, which presents as every mutation failing rather than as a grant
-- problem.
DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sprintwire_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.workspace_event_seq TO sprintwire_app';
  END IF;
END
$grant$;
