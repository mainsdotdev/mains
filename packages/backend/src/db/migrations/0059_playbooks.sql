CREATE TABLE `playbook_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`step_id` text NOT NULL,
	`attempt` integer DEFAULT 1 NOT NULL,
	`status` text NOT NULL,
	`input` text NOT NULL,
	`result` text,
	`evidence` text NOT NULL,
	`error` text,
	`assignment_id` text,
	`worker_run_id` text,
	`trace` text,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`run_id`) REFERENCES `playbook_runs`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "check_playbook_attempts_evidence" CHECK(json_valid("playbook_attempts"."evidence"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_playbook_attempts_step` ON `playbook_attempts` (`run_id`,`step_id`,`attempt`);--> statement-breakpoint
CREATE TABLE `playbook_deliveries` (
	`step_id` text NOT NULL,
	`run_id` text NOT NULL,
	`destination` text NOT NULL,
	`title` text NOT NULL,
	`page_id` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	PRIMARY KEY(`run_id`, `step_id`),
	FOREIGN KEY (`run_id`) REFERENCES `playbook_runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `playbook_files` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`name` text NOT NULL,
	`bytes` blob NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `playbook_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`playbook_id` text NOT NULL,
	`request_key` text NOT NULL,
	`source` text NOT NULL,
	`snapshot` text NOT NULL,
	`status` text NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`playbook_id`) REFERENCES `playbooks`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "check_playbook_runs_snapshot" CHECK(json_valid("playbook_runs"."snapshot"))
);
--> statement-breakpoint
CREATE INDEX `idx_playbook_runs_history` ON `playbook_runs` (`playbook_id`,`started_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_playbook_runs_request` ON `playbook_runs` (`playbook_id`,`request_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_playbook_runs_active` ON `playbook_runs` (`playbook_id`) WHERE "playbook_runs"."status" IN ('running', 'waiting', 'blocked');--> statement-breakpoint
CREATE TABLE `playbooks` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`title` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`steps` text NOT NULL,
	`annotations` text DEFAULT '[]' NOT NULL,
	`canvas_groups` text DEFAULT '[]' NOT NULL,
	`canvas_locked_ids` text DEFAULT '[]' NOT NULL,
	`scheduled` text,
	`next_run_at` integer,
	`schedule_error` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "check_playbooks_steps" CHECK(json_valid("playbooks"."steps")),
	CONSTRAINT "check_playbooks_scheduled" CHECK(json_valid("playbooks"."scheduled") OR "playbooks"."scheduled" IS NULL)
);
--> statement-breakpoint
CREATE INDEX `idx_playbooks_account` ON `playbooks` (`account_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `idx_playbooks_next_run` ON `playbooks` (`next_run_at`);--> statement-breakpoint
ALTER TABLE `app_settings` ADD `playbook_condition` text;