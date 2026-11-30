-- SQLite retains capture triggers created by previous versions.
DROP TRIGGER IF EXISTS bridge_tool_calls_identity;
--> statement-breakpoint
DROP TRIGGER IF EXISTS bridge_tool_calls_fence;
--> statement-breakpoint
DROP TRIGGER IF EXISTS bridge_tool_calls_row_insert;
--> statement-breakpoint
DROP TRIGGER IF EXISTS bridge_tool_calls_row_update;
--> statement-breakpoint
DROP TRIGGER IF EXISTS bridge_tool_calls_delete;
--> statement-breakpoint
DROP TRIGGER IF EXISTS bridge_workspace_diffs_identity;
--> statement-breakpoint
DROP TRIGGER IF EXISTS bridge_workspace_diffs_fence;
--> statement-breakpoint
DROP TRIGGER IF EXISTS bridge_workspace_diffs_row_insert;
--> statement-breakpoint
DROP TRIGGER IF EXISTS bridge_workspace_diffs_row_update;
--> statement-breakpoint
DROP TRIGGER IF EXISTS bridge_workspace_diffs_delete;
--> statement-breakpoint
DELETE FROM bridge_outbox WHERE table_name IN ('tool_calls', 'workspace_diffs');
--> statement-breakpoint
DELETE FROM bridge_publications WHERE table_name IN ('tool_calls', 'workspace_diffs');
--> statement-breakpoint
DELETE FROM bridge_pending_links WHERE table_name IN ('tool_calls', 'workspace_diffs');
--> statement-breakpoint
DELETE FROM bridge_aliases WHERE table_name IN ('tool_calls', 'workspace_diffs');
--> statement-breakpoint
DELETE FROM bridge_id_map WHERE table_name IN ('tool_calls', 'workspace_diffs');
--> statement-breakpoint
DELETE FROM bridge_tombstones WHERE table_name IN ('tool_calls', 'workspace_diffs');
--> statement-breakpoint
DELETE FROM bridge_exclusions WHERE table_name IN ('tool_calls', 'workspace_diffs');
--> statement-breakpoint
DELETE FROM bridge_row_clock WHERE table_name IN ('tool_calls', 'workspace_diffs');
