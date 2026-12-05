-- Legacy acknowledgements were durable, but did not prove that the
-- acknowledging device could recover from a retired sync epoch.
ALTER TABLE agent_sync ADD COLUMN drain_recovery_epoch integer;
ALTER TABLE agent_sync ADD CONSTRAINT agent_sync_recovery_proof CHECK (
    drain_recovery_epoch IS NULL OR (drained_at IS NOT NULL AND drain_recovery_epoch >= 0)
);

-- A conservative two-sided guard. Use IS DISTINCT FROM for old nullable
-- habit owners: unknown owners must not silently pass a future erasure check.
-- The audit materializes both sides once, not once per candidate account.
CREATE VIEW agent_mirror_foreign_ref_accounts WITH (security_invoker = true) AS
WITH edges (owner_a, owner_b) AS (
    SELECT wc.owner_id, wp.owner_id FROM task c JOIN workspace wc ON wc.id=c.workspace_id
    JOIN task p ON p.id=c.parent_id JOIN workspace wp ON wp.id=p.workspace_id
    WHERE wc.owner_id<>wp.owner_id
    UNION ALL
    SELECT wt.owner_id, wp.owner_id FROM task t JOIN workspace wt ON wt.id=t.workspace_id
    JOIN project p ON p.id=t.project_id JOIN workspace wp ON wp.id=p.workspace_id
    WHERE wt.owner_id<>wp.owner_id
    UNION ALL
    SELECT h.user_id, w.owner_id FROM habit h JOIN workspace w ON w.id=h.workspace_id
    WHERE h.user_id IS DISTINCT FROM w.owner_id
    UNION ALL
    SELECT l.user_id, w.owner_id FROM habit_log l JOIN workspace w ON w.id=l.workspace_id
    WHERE l.user_id IS DISTINCT FROM w.owner_id
    UNION ALL
    SELECT l.user_id, h.user_id FROM habit_log l JOIN habit h ON h.id=l.habit_id
    WHERE l.user_id IS DISTINCT FROM h.user_id
    UNION ALL
    SELECT a.user_id, h.user_id FROM achievement a JOIN habit h ON h.id=a.habit_id
    WHERE a.user_id IS DISTINCT FROM h.user_id
    UNION ALL
    SELECT ws.owner_id, wt.owner_id FROM pomodoro_session s JOIN workspace ws ON ws.id=s.workspace_id
    JOIN task t ON t.id=s.task_id JOIN workspace wt ON wt.id=t.workspace_id
    WHERE ws.owner_id<>wt.owner_id
    UNION ALL
    SELECT wm.owner_id, wp.owner_id FROM meeting m JOIN workspace wm ON wm.id=m.workspace_id
    JOIN project p ON p.id=m.project_id JOIN workspace wp ON wp.id=p.workspace_id
    WHERE wm.owner_id<>wp.owner_id
)
SELECT DISTINCT owner_id AS user_id FROM edges CROSS JOIN LATERAL unnest(ARRAY[owner_a,owner_b]) AS owner_id
WHERE owner_id IS NOT NULL;
