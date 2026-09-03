-- Confirm-before-write, as a table (PROJECT.md §7 rule 3).
--
-- A row is an approval: pending while `approved_at` is null, live once a human
-- has set it, and spent once `consumed_at` is. The row is the authority, and
-- there is deliberately no signed token anywhere in the design — a signature
-- would prove only that the server issued it, and the server would issue one
-- the moment an agent asked, so an agent could mint its own approval by being
-- refused once. `ai.approve` is the act that grants it, and the choke point
-- admits that procedure only from a human actor.
--
-- The three CHECK constraints are the part worth reading. The last one is the
-- invariant the table exists for: nothing can be spent that was never approved,
-- stated where no future procedure can forget it.

CREATE TABLE "ai_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"procedure_path" text NOT NULL,
	"fingerprint" text NOT NULL,
	"args" jsonb NOT NULL,
	"risk" text NOT NULL,
	"run_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"approved_at" timestamp with time zone,
	"approved_by_id" uuid,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_approvals_risk_ck" CHECK ("ai_approvals"."risk" in ('low', 'medium', 'destructive')),
	CONSTRAINT "ai_approvals_approved_ck" CHECK (("ai_approvals"."approved_at" is null) = ("ai_approvals"."approved_by_id" is null)),
	CONSTRAINT "ai_approvals_consumed_ck" CHECK ("ai_approvals"."consumed_at" is null or "ai_approvals"."approved_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD CONSTRAINT "ai_approvals_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD CONSTRAINT "ai_approvals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD CONSTRAINT "ai_approvals_approved_by_id_users_id_fk" FOREIGN KEY ("approved_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_approvals_workspace_idx" ON "ai_approvals" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "ai_approvals_workspace_user_idx" ON "ai_approvals" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE INDEX "ai_approvals_run_idx" ON "ai_approvals" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "ai_approvals_expires_idx" ON "ai_approvals" USING btree ("expires_at");--> statement-breakpoint

-- Row-level security, on the same terms as every other tenant-scoped table.
--
-- Migration 0002 raises if a table carries `workspace_id` and has no policy,
-- and `rls.test.ts` asserts ENABLE *and* FORCE on every such table against a
-- real Postgres. Not a formality here either: these rows record which
-- destructive actions somebody authorised an agent to take, on what arguments,
-- and where.
ALTER TABLE "ai_approvals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_approvals" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

DROP POLICY IF EXISTS ai_approvals_workspace_isolation ON ai_approvals;--> statement-breakpoint

CREATE POLICY ai_approvals_workspace_isolation ON ai_approvals
  FOR ALL
  TO PUBLIC
  USING (workspace_id = nullif(current_setting('sprintwire.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = nullif(current_setting('sprintwire.workspace_id', true), '')::uuid);--> statement-breakpoint

-- Stated explicitly for the reason 0005 states it: default privileges belong to
-- the role that set them, so an install whose migrations ran as a different
-- owner would otherwise reach a table it cannot write — which presents as every
-- agent mutation failing rather than as a grant problem.
DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sprintwire_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_approvals TO sprintwire_app';
  END IF;
END
$grant$;
