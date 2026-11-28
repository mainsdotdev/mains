CREATE TABLE pulse_webhook_endpoints (
    id TEXT PRIMARY KEY NOT NULL,
    owner_hash TEXT NOT NULL,
    secret_hash TEXT NOT NULL,
    public_key TEXT NOT NULL
);
CREATE INDEX pulse_webhook_endpoints_owner ON pulse_webhook_endpoints(owner_hash);

CREATE TABLE pulse_webhook_deliveries (
    id TEXT PRIMARY KEY NOT NULL,
    hook_id TEXT NOT NULL REFERENCES pulse_webhook_endpoints(id) ON DELETE CASCADE,
    event_hash TEXT NOT NULL,
    received_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    ciphertext TEXT,
    UNIQUE(hook_id, event_hash)
);
CREATE INDEX pulse_webhook_deliveries_expiry ON pulse_webhook_deliveries(expires_at);
CREATE INDEX pulse_webhook_deliveries_pending ON pulse_webhook_deliveries(hook_id, received_at) WHERE ciphertext IS NOT NULL;

CREATE TABLE webhook_rate_limits (
    id TEXT PRIMARY KEY NOT NULL,
    count INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX webhook_rate_limits_expiry ON webhook_rate_limits(expires_at);
