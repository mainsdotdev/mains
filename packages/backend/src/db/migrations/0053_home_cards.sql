CREATE TABLE `home_card_artwork` (
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`key` text NOT NULL,
	`mime` text NOT NULL,
	`bytes` blob NOT NULL,
	`width` integer NOT NULL,
	`height` integer NOT NULL,
	`last_used_at` integer NOT NULL,
	PRIMARY KEY(`account_id`, `provider_id`, `key`),
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `home_card_completions` (
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`source` text NOT NULL,
	`item_id` text NOT NULL,
	`content_version` text NOT NULL,
	PRIMARY KEY(`account_id`, `provider_id`, `source`, `item_id`, `content_version`),
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `home_card_feeds` (
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`settings` text NOT NULL,
	`state` text NOT NULL,
	PRIMARY KEY(`account_id`, `provider_id`),
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
