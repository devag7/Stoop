CREATE TYPE "public"."scheduled_message_status" AS ENUM('pending', 'sending', 'sent', 'failed', 'cancelled');--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'reminder';--> statement-breakpoint
CREATE TABLE "scheduled_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"reply_to_message_id" uuid,
	"body" text NOT NULL,
	"body_rich" jsonb,
	"mentions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"send_at" timestamp with time zone NOT NULL,
	"status" "scheduled_message_status" DEFAULT 'pending' NOT NULL,
	"claimed_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"sent_message_id" uuid,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "saved_items" ADD COLUMN "reminded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "scheduled_messages" ADD CONSTRAINT "scheduled_messages_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_messages" ADD CONSTRAINT "scheduled_messages_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_messages" ADD CONSTRAINT "scheduled_messages_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_messages" ADD CONSTRAINT "scheduled_messages_reply_to_message_id_messages_id_fk" FOREIGN KEY ("reply_to_message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "scheduled_messages_due_idx" ON "scheduled_messages" USING btree ("send_at") WHERE "scheduled_messages"."status" in ('pending', 'sending');--> statement-breakpoint
CREATE INDEX "scheduled_messages_author_idx" ON "scheduled_messages" USING btree ("workspace_id","author_id","status","send_at");--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Row-level security for the new tenant table.
-- ---------------------------------------------------------------------------
-- Same shape as 0010, for the same reason: migration 0002 refuses a
-- `workspace_id` table that has no policy, so this is what makes the table
-- legal. FORCE, USING *and* WITH CHECK.
--
-- Like `saved_items`, a scheduled message is private to its author, and RLS
-- cannot say so — the policy scopes to the tenant and every member passes it.
-- The `author_id` predicate is the procedure layer's job; this is the backstop.
DO $rls$
DECLARE
  target text;
  new_tables CONSTANT text[] := ARRAY['scheduled_messages'];
BEGIN
  FOREACH target IN ARRAY new_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', target);

    EXECUTE format(
      'DROP POLICY IF EXISTS %I ON public.%I',
      target || '_workspace_isolation', target);

    EXECUTE format(
      'CREATE POLICY %I ON public.%I'
      '  FOR ALL'
      '  TO PUBLIC'
      '  USING (workspace_id = nullif(current_setting(''sprintwire.workspace_id'', true), '''')::uuid)'
      '  WITH CHECK (workspace_id = nullif(current_setting(''sprintwire.workspace_id'', true), '''')::uuid)',
      target || '_workspace_isolation', target);
  END LOOP;
END
$rls$;
--> statement-breakpoint

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sprintwire_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.scheduled_messages TO sprintwire_app';
  END IF;
END
$grants$;
--> statement-breakpoint

DO $verify$
DECLARE
  broken text[];
BEGIN
  SELECT array_agg(c.relname::text) INTO broken
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname = ANY (ARRAY['scheduled_messages'])
     AND NOT (c.relrowsecurity AND c.relforcerowsecurity);

  IF broken IS NOT NULL THEN
    RAISE EXCEPTION 'sprintwire RLS: % is not FORCE-protected.', broken;
  END IF;
END
$verify$;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- The timer's questions, which belong to no tenant.
-- ---------------------------------------------------------------------------
-- "What is due?" spans every workspace, so it cannot be asked with a workspace
-- scope set, and both tables are FORCE'd. Same answer as 0007 and 0008:
-- SECURITY DEFINER, narrow, search_path pinned, EXECUTE only for the app role.
--
-- What is privileged is only *whose turn it is*. Everything done about it — the
-- notification, the message — goes back through a workspace scope or through the
-- procedure layer as the person concerned.

-- A reminder is delivered once: the claim stamps `reminded_at`, so two replicas
-- cannot both deliver it and a crash after the claim loses at most one reminder
-- rather than repeating it forever. That is the right way round for a nudge.
CREATE OR REPLACE FUNCTION public.sprintwire_claim_due_reminders(
  at timestamptz,
  max_rows integer
)
RETURNS SETOF public.saved_items
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  UPDATE public.saved_items s
     SET reminded_at = at
   WHERE s.id IN (
     SELECT si.id
       FROM public.saved_items si
      WHERE si.remind_at IS NOT NULL
        AND si.remind_at <= at
        AND si.reminded_at IS NULL
        AND si.completed_at IS NULL
      ORDER BY si.remind_at
      FOR UPDATE SKIP LOCKED
      LIMIT max_rows
   )
  RETURNING s.*;
$fn$;
--> statement-breakpoint

-- A scheduled message is the opposite trade: silently losing one is worse than
-- retrying, so the claim is a lease. `sending` with an expired `claimed_at` was
-- taken by a process that died, and is claimable again. The server gives up after
-- a few attempts rather than retrying forever.
CREATE OR REPLACE FUNCTION public.sprintwire_claim_due_scheduled_messages(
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
  UPDATE public.scheduled_messages m
     SET status = 'sending',
         claimed_at = at,
         attempts = m.attempts + 1,
         updated_at = at
   WHERE m.id IN (
     SELECT sm.id
       FROM public.scheduled_messages sm
      WHERE (sm.status = 'pending' AND sm.send_at <= at)
         OR (sm.status = 'sending' AND sm.claimed_at <= at - lease)
      ORDER BY sm.send_at
      FOR UPDATE SKIP LOCKED
      LIMIT max_rows
   )
  RETURNING m.*;
$fn$;
--> statement-breakpoint

-- Only a row still `sending` can be finished, so a person cancelling in the
-- instant before this runs cannot be overwritten by a stale worker.
CREATE OR REPLACE FUNCTION public.sprintwire_finish_scheduled_message(
  message_id uuid,
  new_status public.scheduled_message_status,
  sent_id uuid,
  failure text
)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  UPDATE public.scheduled_messages
     SET status = new_status,
         sent_message_id = sent_id,
         error = failure,
         updated_at = now()
   WHERE id = message_id
     AND status = 'sending';
$fn$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION public.sprintwire_claim_due_reminders(timestamptz, integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.sprintwire_claim_due_scheduled_messages(timestamptz, interval, integer) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.sprintwire_finish_scheduled_message(uuid, public.scheduled_message_status, uuid, text) FROM PUBLIC;--> statement-breakpoint

DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sprintwire_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.sprintwire_claim_due_reminders(timestamptz, integer) TO sprintwire_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.sprintwire_claim_due_scheduled_messages(timestamptz, interval, integer) TO sprintwire_app';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.sprintwire_finish_scheduled_message(uuid, public.scheduled_message_status, uuid, text) TO sprintwire_app';
  END IF;
END
$grant$;
