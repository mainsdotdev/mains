CREATE INDEX `idx_run_artifacts_history` ON `run_artifacts` (`run_id`,CASE
  WHEN json_valid(metadata) AND (metadata ->> '$.voice') = 1
    AND CASE json_type(metadata -> '$.voiceStartedAt') WHEN 'integer' THEN 1 WHEN 'real' THEN 1 ELSE 0 END
  THEN CAST(metadata ->> '$.voiceStartedAt' AS INTEGER)
  ELSE created_at * 1000 END);--> statement-breakpoint
CREATE INDEX `idx_tool_calls_history` ON `tool_calls` (`run_id`,created_at * 1000);