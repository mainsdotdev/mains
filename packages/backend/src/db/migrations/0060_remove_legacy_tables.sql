-- Drop retired tables and their Bridge metadata.
DROP TABLE IF EXISTS `project_resources`;
--> statement-breakpoint
DROP TABLE IF EXISTS `workspace_activity`;
--> statement-breakpoint
DROP TABLE IF EXISTS `review_findings`;
--> statement-breakpoint
DROP TABLE IF EXISTS `reviews`;
--> statement-breakpoint
DELETE FROM bridge_outbox WHERE table_name IN ('workspace_activity', 'review_findings', 'reviews');
--> statement-breakpoint
DELETE FROM bridge_publications WHERE table_name IN ('workspace_activity', 'review_findings', 'reviews');
--> statement-breakpoint
DELETE FROM bridge_pending_links WHERE table_name IN ('workspace_activity', 'review_findings', 'reviews') OR parent_table IN ('workspace_activity', 'review_findings', 'reviews');
--> statement-breakpoint
DELETE FROM bridge_aliases WHERE table_name IN ('workspace_activity', 'review_findings', 'reviews');
--> statement-breakpoint
DELETE FROM bridge_id_map WHERE table_name IN ('workspace_activity', 'review_findings', 'reviews');
--> statement-breakpoint
DELETE FROM bridge_tombstones WHERE table_name IN ('workspace_activity', 'review_findings', 'reviews');
--> statement-breakpoint
DELETE FROM bridge_exclusions WHERE table_name IN ('workspace_activity', 'review_findings', 'reviews');
--> statement-breakpoint
DELETE FROM bridge_row_clock WHERE table_name IN ('workspace_activity', 'review_findings', 'reviews');
--> statement-breakpoint
UPDATE bridge_config SET backfill_table = NULL, backfill_pk = NULL WHERE backfill_table IN ('workspace_activity', 'review_findings', 'reviews');
--> statement-breakpoint
-- Preserve entities still backing an issue, even if marked as a task or signal.
CREATE TEMP TABLE `retired_entities` (`id` text PRIMARY KEY);
--> statement-breakpoint
INSERT INTO temp.`retired_entities` (`id`)
SELECT `id` FROM `entities`
WHERE (`kind` IN ('task', 'signal') OR EXISTS (SELECT 1 FROM `signals` WHERE `entity_id` = `entities`.`id`))
  AND NOT EXISTS (SELECT 1 FROM `issues` WHERE `entity_id` = `entities`.`id`);
--> statement-breakpoint
CREATE TEMP TABLE `retired_sentry_resources` (`id` text PRIMARY KEY);
--> statement-breakpoint
INSERT INTO temp.`retired_sentry_resources` (`id`)
SELECT `id` FROM `connection_resources`
WHERE `kind` = 'sentry_project'
   OR `connection_id` IN (SELECT `id` FROM `connections` WHERE `provider` = 'sentry');
--> statement-breakpoint
-- SQLite foreign keys are suspended during backend migrations. Detach run links
-- explicitly and suppress Bridge capture for these local-only references.
CREATE TEMP TABLE `legacy_removal_bridge_state` AS SELECT `applying` FROM `bridge_state` WHERE `id` = 1;
--> statement-breakpoint
UPDATE `bridge_state` SET `applying` = 1 WHERE `id` = 1;
--> statement-breakpoint
UPDATE `run_context` SET `entity_id` = NULL
WHERE `entity_id` IN (SELECT `id` FROM temp.`retired_entities`);
--> statement-breakpoint
UPDATE `run_artifacts` SET `entity_id` = NULL
WHERE `entity_id` IN (SELECT `id` FROM temp.`retired_entities`);
--> statement-breakpoint
UPDATE `bridge_state` SET `applying` = (SELECT `applying` FROM temp.`legacy_removal_bridge_state`) WHERE `id` = 1;
--> statement-breakpoint
DROP TABLE temp.`legacy_removal_bridge_state`;
--> statement-breakpoint
DROP TABLE IF EXISTS `tasks`;
--> statement-breakpoint
DROP TABLE IF EXISTS `signals`;
--> statement-breakpoint
DELETE FROM `entities` WHERE `id` IN (SELECT `id` FROM temp.`retired_entities`);
--> statement-breakpoint
DROP TABLE temp.`retired_entities`;
--> statement-breakpoint
DELETE FROM `sync_cursors`
WHERE `fetcher_id` = 'sentry:issues' OR `resource_id` IN (SELECT `id` FROM temp.`retired_sentry_resources`);
--> statement-breakpoint
DELETE FROM `issue_status_mappings` WHERE `resource_id` IN (SELECT `id` FROM temp.`retired_sentry_resources`);
--> statement-breakpoint
UPDATE `entities` SET `resource_id` = NULL WHERE `resource_id` IN (SELECT `id` FROM temp.`retired_sentry_resources`);
--> statement-breakpoint
DELETE FROM `connection_resources` WHERE `id` IN (SELECT `id` FROM temp.`retired_sentry_resources`);
--> statement-breakpoint
DROP TABLE temp.`retired_sentry_resources`;
--> statement-breakpoint
DELETE FROM `connection_states` WHERE `id` = 'sentry';
--> statement-breakpoint
UPDATE `connection_states` SET `connection_id` = NULL, `is_connected` = 0
WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `provider` = 'sentry');
--> statement-breakpoint
UPDATE `entities` SET `connection_id` = NULL
WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `provider` = 'sentry');
--> statement-breakpoint
DELETE FROM `connection_tokens`
WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `provider` = 'sentry');
--> statement-breakpoint
DELETE FROM `connections` WHERE `provider` = 'sentry';
--> statement-breakpoint
-- Preserve the automation and its run history while retiring its scheduler.
UPDATE `automations` SET `is_active` = 0, `next_run_at` = NULL, `updated_at` = unixepoch()
WHERE `action` = 'sync:sentry' AND (`is_active` = 1 OR `next_run_at` IS NOT NULL);
