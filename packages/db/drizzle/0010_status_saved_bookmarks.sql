CREATE TABLE "channel_bookmarks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"emoji" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "saved_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"message_id" uuid,
	"work_item_id" uuid,
	"document_id" uuid,
	"note" text,
	"remind_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "saved_items_single_target_ck" CHECK ((
        ("saved_items"."message_id" is not null)::int
        + ("saved_items"."work_item_id" is not null)::int
        + ("saved_items"."document_id" is not null)::int
      ) = 1)
);
--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "status_emoji" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "status_text" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "status_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "dnd_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_bookmarks" ADD CONSTRAINT "channel_bookmarks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_bookmarks" ADD CONSTRAINT "channel_bookmarks_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_bookmarks" ADD CONSTRAINT "channel_bookmarks_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_items" ADD CONSTRAINT "saved_items_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_items" ADD CONSTRAINT "saved_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_items" ADD CONSTRAINT "saved_items_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_items" ADD CONSTRAINT "saved_items_work_item_id_work_items_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "public"."work_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_bookmarks_channel_idx" ON "channel_bookmarks" USING btree ("channel_id","sort_order");--> statement-breakpoint
CREATE INDEX "channel_bookmarks_workspace_idx" ON "channel_bookmarks" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "saved_items_user_idx" ON "saved_items" USING btree ("workspace_id","user_id","completed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "saved_items_user_message_uq" ON "saved_items" USING btree ("user_id","message_id") WHERE "saved_items"."message_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "saved_items_user_work_item_uq" ON "saved_items" USING btree ("user_id","work_item_id") WHERE "saved_items"."work_item_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "saved_items_user_document_uq" ON "saved_items" USING btree ("user_id","document_id") WHERE "saved_items"."document_id" is not null;--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Row-level security for the two new tables.
-- ---------------------------------------------------------------------------
-- Migration 0002 raises if any table carries `workspace_id` and is not in its
-- list, so a new tenant-scoped table without a policy is a failed migration
-- rather than a silent hole. This is that policy, written the same way: FORCE,
-- so an owner connection is subject to it; USING *and* WITH CHECK, because
-- USING alone still lets an INSERT plant a row into another tenant and lets an
-- UPDATE move one out of this one.
--
-- Note what these policies do NOT decide. `saved_items` rows are private to one
-- person inside the workspace, and RLS cannot express that — the policy scopes
-- to the tenant, and every member of the tenant passes it. The `user_id`
-- predicate is the procedure layer's job, exactly as it is for a private
-- channel or a personal saved view. This is the backstop, not the model.
DO $rls$
DECLARE
  target text;
  new_tables CONSTANT text[] := ARRAY['channel_bookmarks', 'saved_items'];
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

-- The app role is granted DML on ALL TABLES as of migration 0002, and default
-- privileges cover anything created afterwards *by the same role*. Migrations
-- run as the owner and 0002 set those defaults for the owner, so this is
-- belt-and-braces — and cheap enough to be worth it, because the failure it
-- prevents is "the app cannot read a table that exists", found in production.
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sprintwire_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.channel_bookmarks TO sprintwire_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.saved_items TO sprintwire_app';
  END IF;
END
$grants$;
--> statement-breakpoint

-- Prove it took. ENABLE without FORCE and a policy that failed to attach both
-- look like success from the migration runner's point of view.
DO $verify$
DECLARE
  broken text[];
BEGIN
  SELECT array_agg(c.relname::text) INTO broken
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname = ANY (ARRAY['channel_bookmarks', 'saved_items'])
     AND NOT (c.relrowsecurity AND c.relforcerowsecurity);

  IF broken IS NOT NULL THEN
    RAISE EXCEPTION 'sprintwire RLS: % is not FORCE-protected.', broken;
  END IF;
END
$verify$;
