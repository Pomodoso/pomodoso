-- Only approved, redeemed pairings become agents. Pending requests have no
-- account until the user signs in and approves an explicit set of scopes.
CREATE TABLE agent_pairing (
    -- Server-generated locator for the short-lived challenge, distinct from
    -- the client-generated agent id so create never probes existing agents.
    id UUID PRIMARY KEY,
    agent_id UUID NOT NULL,
    name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    secret_hash BYTEA NOT NULL CHECK (octet_length(secret_hash) = 32),
    code_hash BYTEA NOT NULL CHECK (octet_length(code_hash) = 32),
    expires_at TIMESTAMPTZ NOT NULL,
    user_id UUID REFERENCES "user"(id) ON DELETE CASCADE,
    scopes TEXT[],
    CHECK ((user_id IS NULL) = (scopes IS NULL))
);
CREATE INDEX agent_pairing_expiry_idx ON agent_pairing (expires_at);
CREATE INDEX agent_pairing_user_idx ON agent_pairing (user_id) WHERE user_id IS NOT NULL;

CREATE TABLE agent (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    token_hash BYTEA UNIQUE CHECK (octet_length(token_hash) = 32),
    scopes TEXT[] NOT NULL CHECK (cardinality(scopes) > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ,
    CHECK ((revoked_at IS NULL) = (token_hash IS NOT NULL))
);
CREATE INDEX agent_user_idx ON agent (user_id);
