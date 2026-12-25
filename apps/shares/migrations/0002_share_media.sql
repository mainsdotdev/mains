ALTER TABLE conversation_shares ADD COLUMN media_state TEXT NOT NULL DEFAULT 'none'
  CHECK (media_state IN ('none', 'pending', 'ready'));

CREATE INDEX shares_media_expiration ON conversation_shares(expires_at) WHERE media_state <> 'none';
