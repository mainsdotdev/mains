ALTER TABLE `pulse_webhook_receipts` ADD `is_test` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `pulses` ADD `schedule` text;