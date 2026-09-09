-- The two orderings the board and the backlog actually use.
--
-- `workItem.list` sorts by `sort_order` unless told otherwise, and `sort_order`
-- appeared in no index. So the default view of the product — a board, scoped to
-- a project — filtered on `work_items_workspace_project_state_idx` and then
-- sorted whatever survived. Fine for the eighteen rows the seed script makes;
-- a sort of several thousand on every board load for a project that has been
-- in use a year. The one ordering nobody chooses is the one everybody gets.
--
-- `created` was the same story: an index on (workspace_id, updated_at) and
-- none on created_at, so "newest first" sorted too.
--
-- Both are partial on `deleted_at IS NULL`, which every list predicate carries,
-- so the index holds no rows a query can return. `notifications_user_unread_idx`
-- is partial for the same reason.
--
-- CONCURRENTLY is deliberately absent: it cannot run inside a transaction and
-- the runner wraps each file in one. On a table small enough for the write lock
-- to matter it is milliseconds; an operator who cannot take it on a large one
-- builds these by hand first, and IF NOT EXISTS makes this file a no-op.

CREATE INDEX IF NOT EXISTS "work_items_workspace_project_sort_idx" ON "work_items" USING btree ("workspace_id","project_id","sort_order") WHERE deleted_at IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "work_items_workspace_created_idx" ON "work_items" USING btree ("workspace_id","created_at" DESC NULLS LAST) WHERE deleted_at IS NULL;
