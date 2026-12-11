-- One coarse timestamp per credential; no request or activity history.
ALTER TABLE agent ADD COLUMN last_used_at TIMESTAMPTZ;
