-- Limited sync is keyed to the account, not to an agent grant or a device row.
-- The device may claim the slot on its first sync, before its registry upload.
CREATE TABLE agent_sync (
    user_id UUID PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
    agent_sync_device_id UUID,
    switched_at TIMESTAMPTZ,
    drain_until TIMESTAMPTZ,
    drained_at TIMESTAMPTZ,
    drain_receipt UUID,
    sync_epoch INTEGER NOT NULL DEFAULT 0 CHECK (sync_epoch >= 0),
    CHECK (drained_at IS NULL OR drain_until IS NOT NULL),
    CHECK (drain_receipt IS NULL OR drain_until IS NOT NULL)
);
