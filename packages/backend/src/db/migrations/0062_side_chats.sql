ALTER TABLE `runs` ADD `side_chat_parent_id` text REFERENCES runs(id) ON DELETE CASCADE;--> statement-breakpoint
CREATE INDEX `idx_runs_side_chat_parent` ON `runs` (`side_chat_parent_id`,`updated_at`);
