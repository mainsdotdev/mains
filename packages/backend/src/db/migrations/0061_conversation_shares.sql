-- Preserve any sharing data created by the separate development migrations.
CREATE TABLE IF NOT EXISTS `run_share_credentials` (
	`origin` text PRIMARY KEY NOT NULL,
	`token` blob NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `run_shares` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text,
	`origin` text NOT NULL,
	`revision` text NOT NULL,
	`key` blob NOT NULL,
	`envelope` text,
	`expires_at` integer NOT NULL,
	`revoking` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `uniq_run_shares_run` ON `run_shares` (`run_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `run_share_media` (
	`share_id` text PRIMARY KEY NOT NULL,
	`ciphertext` blob NOT NULL,
	FOREIGN KEY (`share_id`) REFERENCES `run_shares`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
-- Keep this as an ALTER so development databases with an existing table gain the column.
ALTER TABLE `run_shares` ADD `link_preview` text;
