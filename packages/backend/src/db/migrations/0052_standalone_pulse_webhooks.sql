ALTER TABLE `pulse_webhooks` RENAME COLUMN "hub_url" TO "relay_url";--> statement-breakpoint
CREATE TABLE `pulse_webhook_identity` (
	`relay_url` text PRIMARY KEY NOT NULL,
	`token` blob NOT NULL
);
--> statement-breakpoint
ALTER TABLE `pulse_webhooks` DROP COLUMN `bridge_account_id`;
--> statement-breakpoint
UPDATE `pulse_webhooks` SET `registered` = 0;
