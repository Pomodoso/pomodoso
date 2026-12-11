-- The daily agent allowance renews at the account's local midnight.
--
-- resets_at is fixed when a window opens (the next local midnight then), so a
-- later timezone change can't move the reset earlier or later. Nullable so
-- the previous release keeps writing during a rolling deploy (and after a
-- rollback): a NULL means the old UTC-day window, which ends at the next UTC
-- midnight after `day`, and the server reads it that way.
ALTER TABLE agent_daily_usage ADD COLUMN resets_at TIMESTAMPTZ;
UPDATE agent_daily_usage SET resets_at = ((day + 1)::timestamp AT TIME ZONE 'UTC');

-- The timezone of the browser that last approved an agent: the fallback for
-- an account whose devices never synced a `timezone` setting (most Free
-- accounts). Kept on the account, not in user_setting, so it never syncs to
-- clients nor counts as data outside the agent mirror. Goes with the account.
ALTER TABLE "user" ADD COLUMN agent_timezone TEXT;
