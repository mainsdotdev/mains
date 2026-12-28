CREATE TABLE `run_session_history` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`run_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`session_id` text NOT NULL,
	`handed_off_at` integer NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`provider_id`) REFERENCES `providers`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `idx_run_session_history_run` ON `run_session_history` (`run_id`,`handed_off_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_run_session_history_session` ON `run_session_history` (`provider_id`,`session_id`,`run_id`);
