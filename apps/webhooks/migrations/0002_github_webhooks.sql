CREATE TABLE pulse_github_webhooks (
    hook_id TEXT PRIMARY KEY NOT NULL REFERENCES pulse_webhook_endpoints(id) ON DELETE CASCADE,
    generation TEXT NOT NULL,
    revision TEXT NOT NULL,
    event_name TEXT NOT NULL,
    actions TEXT NOT NULL CHECK (json_valid(actions))
);
