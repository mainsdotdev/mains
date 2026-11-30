CREATE TABLE `pulse_webhook_receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`hook_id` text NOT NULL,
	`received_at` integer NOT NULL,
	`status` text NOT NULL,
	`run_id` text,
	`error` text,
	FOREIGN KEY (`hook_id`) REFERENCES `pulse_webhooks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_pulse_webhook_receipts_hook_time` ON `pulse_webhook_receipts` (`hook_id`,`received_at`);--> statement-breakpoint
CREATE TABLE `pulse_webhooks` (
	`pulse_id` text PRIMARY KEY NOT NULL,
	`id` text NOT NULL,
	`hub_url` text NOT NULL,
	`bridge_account_id` text NOT NULL,
	`public_key` text NOT NULL,
	`credentials` blob NOT NULL,
	`registered` integer DEFAULT false NOT NULL,
	`accept_after` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pulse_webhooks_id_unique` ON `pulse_webhooks` (`id`);--> statement-breakpoint
ALTER TABLE `pulses` ADD `schedule_enabled` integer DEFAULT true NOT NULL;