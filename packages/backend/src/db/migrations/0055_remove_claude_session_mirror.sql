-- DROP TABLE removes its capture triggers and fires none, so no tombstone is published.
DROP TABLE `provider_session_entries`;
--> statement-breakpoint
DELETE FROM bridge_outbox WHERE table_name = 'provider_session_entries';
--> statement-breakpoint
DELETE FROM bridge_publications WHERE table_name = 'provider_session_entries';
--> statement-breakpoint
DELETE FROM bridge_pending_links WHERE table_name = 'provider_session_entries';
--> statement-breakpoint
DELETE FROM bridge_aliases WHERE table_name = 'provider_session_entries';
--> statement-breakpoint
DELETE FROM bridge_id_map WHERE table_name = 'provider_session_entries';
--> statement-breakpoint
DELETE FROM bridge_tombstones WHERE table_name = 'provider_session_entries';
--> statement-breakpoint
DELETE FROM bridge_exclusions WHERE table_name = 'provider_session_entries';
--> statement-breakpoint
DELETE FROM bridge_row_clock WHERE table_name = 'provider_session_entries';
