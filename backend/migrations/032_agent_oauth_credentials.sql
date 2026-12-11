-- Each active agent has exactly one credential: a pairing secret hash or a
-- Supabase OAuth client binding. Keep revoked OAuth bindings so older tokens
-- cannot be made valid again by silently recreating the same grant.
ALTER TABLE agent ADD COLUMN oauth_client_id UUID;
ALTER TABLE agent DROP CONSTRAINT agent_check;
ALTER TABLE agent ADD CONSTRAINT agent_single_credential CHECK (
    (revoked_at IS NULL AND (token_hash IS NOT NULL) <> (oauth_client_id IS NOT NULL))
    OR (revoked_at IS NOT NULL AND token_hash IS NULL)
);
CREATE UNIQUE INDEX agent_oauth_client_user_idx ON agent (user_id, oauth_client_id)
    WHERE oauth_client_id IS NOT NULL;
