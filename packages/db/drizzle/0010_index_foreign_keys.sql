CREATE INDEX "ai_approvals_user_idx" ON "ai_approvals" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "ai_approvals_approved_by_idx" ON "ai_approvals" USING btree ("approved_by_id");--> statement-breakpoint
CREATE INDEX "channel_bookmarks_created_by_idx" ON "channel_bookmarks" USING btree ("created_by_id");--> statement-breakpoint
CREATE INDEX "saved_items_message_idx" ON "saved_items" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "scheduled_messages_author_fk_idx" ON "scheduled_messages" USING btree ("author_id");--> statement-breakpoint
CREATE INDEX "scheduled_messages_channel_idx" ON "scheduled_messages" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX "scheduled_messages_reply_to_idx" ON "scheduled_messages" USING btree ("reply_to_message_id");