CREATE TABLE conversation_shares (
  id TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL,
  envelope TEXT,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE INDEX shares_active_owner ON conversation_shares(owner_hash, expires_at) WHERE envelope IS NOT NULL;
CREATE INDEX shares_expiration ON conversation_shares(expires_at);

CREATE TABLE share_rate_limits (
  id TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE INDEX share_rate_limit_expiration ON share_rate_limits(expires_at);
