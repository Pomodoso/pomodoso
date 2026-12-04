-- Retain past OAuth grants, but allow a new agent UUID after the prior
-- provider consent and refresh sessions have actually been revoked.
ALTER TABLE agent ADD COLUMN oauth_provider_revoked_at TIMESTAMPTZ;
ALTER TABLE agent ADD COLUMN oauth_token_min_iat BIGINT NOT NULL DEFAULT 0;
ALTER TABLE agent ADD CONSTRAINT agent_oauth_revoked_has_client CHECK (
    oauth_provider_revoked_at IS NULL OR (oauth_client_id IS NOT NULL AND revoked_at IS NOT NULL)
);
DROP INDEX agent_oauth_client_user_idx;
CREATE UNIQUE INDEX agent_oauth_active_client_user_idx ON agent (user_id, oauth_client_id)
    WHERE oauth_client_id IS NOT NULL AND revoked_at IS NULL;
CREATE INDEX agent_oauth_client_history_idx ON agent (user_id, oauth_client_id)
    WHERE oauth_client_id IS NOT NULL;
