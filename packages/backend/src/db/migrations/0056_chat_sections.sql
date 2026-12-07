CREATE TABLE `chat_sections` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`name` text NOT NULL,
	`normalized_name` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_chat_sections_account_name` ON `chat_sections` (`account_id`,`normalized_name`);--> statement-breakpoint
ALTER TABLE `runs` ADD `chat_section_id` text REFERENCES chat_sections(id) ON DELETE SET NULL;--> statement-breakpoint
CREATE INDEX `idx_runs_chat_section_activity` ON `runs` (`chat_section_id`,`provider_id`,`updated_at`,`id`);
