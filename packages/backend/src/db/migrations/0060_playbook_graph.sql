PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_playbook_deliveries` (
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
INSERT INTO `__new_playbook_deliveries`("step_id", "run_id", "destination", "title", "page_id", "created_at") SELECT (
  SELECT json_extract(card.value, '$.id') FROM json_each(r.snapshot, '$.steps') AS card
  WHERE json_extract(card.value, '$.kind') = 'output' LIMIT 1
), d.run_id, d.destination, d.title, d.page_id, d.created_at
FROM playbook_deliveries d JOIN playbook_runs r ON r.id = d.run_id;--> statement-breakpoint
DROP TABLE `playbook_deliveries`;--> statement-breakpoint
ALTER TABLE `__new_playbook_deliveries` RENAME TO `playbook_deliveries`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
ALTER TABLE `app_settings` ADD `playbook_condition` text;--> statement-breakpoint
ALTER TABLE `playbook_attempts` ADD `trace` text;--> statement-breakpoint
-- Preserve the actual pre-V2 path for evidence and chat attribution on pending runs.
UPDATE playbook_attempts AS a SET trace = json_object('path', json((
  SELECT json_group_array(json_extract(p.value, '$.id'))
  FROM playbook_runs r, json_each(r.snapshot, '$.steps') p, json_each(r.snapshot, '$.steps') here
  WHERE r.id = a.run_id AND json_extract(here.value, '$.id') = a.step_id AND p.key < here.key
)));--> statement-breakpoint
UPDATE playbooks SET steps = (SELECT json_group_array(json_set(json_remove(value, '$.nextId'), '$.links',
  json(CASE WHEN json_extract(value, '$.nextId') IS NULL THEN '[]'
       ELSE json_array(json_object('port', 'next', 'to', json_extract(value, '$.nextId'))) END)))
  FROM json_each(steps)),
scheduled = CASE WHEN scheduled IS NOT NULL THEN json_set(scheduled, '$.steps',
  json((SELECT json_group_array(json_set(json_remove(value, '$.nextId'), '$.links',
  json(CASE WHEN json_extract(value, '$.nextId') IS NULL THEN '[]'
       ELSE json_array(json_object('port', 'next', 'to', json_extract(value, '$.nextId'))) END)))
  FROM json_each(scheduled, '$.steps')))) END;--> statement-breakpoint
UPDATE playbook_runs SET snapshot = json_set(snapshot,
  '$.sourceStepId', json_extract(snapshot, '$.steps[0].id'),
  '$.steps', json((SELECT json_group_array(json_set(json_remove(value, '$.nextId'), '$.links',
  json(CASE WHEN json_extract(value, '$.nextId') IS NULL THEN '[]'
       ELSE json_array(json_object('port', 'next', 'to', json_extract(value, '$.nextId'))) END)))
  FROM json_each(snapshot, '$.steps'))));
