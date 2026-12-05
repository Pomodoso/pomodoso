-- Legacy acknowledgements were durable, but did not prove that the
-- acknowledging device could recover from a retired sync epoch.
ALTER TABLE agent_sync ADD COLUMN drain_recovery_epoch integer;
ALTER TABLE agent_sync ADD CONSTRAINT agent_sync_recovery_proof CHECK (
    drain_recovery_epoch IS NULL OR (drained_at IS NOT NULL AND drain_recovery_epoch >= 0)
);

-- Expose only to the backend/audit role. This is a conservative two-sided
-- guard: never touch an account if another account's row depends on it or if
-- its own mirror carries a legacy reference into a foreign account.
CREATE FUNCTION agent_mirror_has_foreign_refs(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM task c JOIN workspace wc ON wc.id=c.workspace_id
        JOIN task p ON p.id=c.parent_id JOIN workspace wp ON wp.id=p.workspace_id
        WHERE wc.owner_id<>wp.owner_id AND p_user IN (wc.owner_id,wp.owner_id)
    ) OR EXISTS (
        SELECT 1 FROM task t JOIN workspace wt ON wt.id=t.workspace_id
        JOIN project p ON p.id=t.project_id JOIN workspace wp ON wp.id=p.workspace_id
        WHERE wt.owner_id<>wp.owner_id AND p_user IN (wt.owner_id,wp.owner_id)
    ) OR EXISTS (
        SELECT 1 FROM habit h JOIN workspace w ON w.id=h.workspace_id
        WHERE h.user_id<>w.owner_id AND p_user IN (h.user_id,w.owner_id)
    ) OR EXISTS (
        SELECT 1 FROM habit_log l JOIN workspace w ON w.id=l.workspace_id
        WHERE l.user_id<>w.owner_id AND p_user IN (l.user_id,w.owner_id)
    ) OR EXISTS (
        SELECT 1 FROM habit_log l JOIN habit h ON h.id=l.habit_id
        WHERE l.user_id<>h.user_id AND p_user IN (l.user_id,h.user_id)
    ) OR EXISTS (
        SELECT 1 FROM achievement a JOIN habit h ON h.id=a.habit_id
        WHERE a.user_id<>h.user_id AND p_user IN (a.user_id,h.user_id)
    ) OR EXISTS (
        SELECT 1 FROM pomodoro_session s JOIN workspace ws ON ws.id=s.workspace_id
        JOIN task t ON t.id=s.task_id JOIN workspace wt ON wt.id=t.workspace_id
        WHERE ws.owner_id<>wt.owner_id AND p_user IN (ws.owner_id,wt.owner_id)
    ) OR EXISTS (
        SELECT 1 FROM meeting m JOIN workspace wm ON wm.id=m.workspace_id
        JOIN project p ON p.id=m.project_id JOIN workspace wp ON wp.id=p.workspace_id
        WHERE wm.owner_id<>wp.owner_id AND p_user IN (wm.owner_id,wp.owner_id)
    )
$$;
REVOKE EXECUTE ON FUNCTION agent_mirror_has_foreign_refs(uuid) FROM PUBLIC;
