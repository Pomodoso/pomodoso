-- One definition of "why can't this account's agent-sync server copy be
-- retired yet", shared by the read-only audit (mcp/ops) and the guarded
-- erasure (src/agent_retention.rs). Returns the first hold, or
-- 'provenance_confirmed' when every check passes. No writes.
-- The same edges as agent_mirror_foreign_ref_accounts (037), but anchored on
-- one account so each check starts from that account's own rows instead of
-- scanning every edge in the database. True if any FK or JSON order
-- reference crosses between `target` and another (or unknown) owner.
CREATE FUNCTION agent_mirror_has_foreign_ref(target uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
SELECT
    -- task.parent_id: our child under another parent, or another child under ours
    EXISTS (SELECT 1 FROM workspace w JOIN task c ON c.workspace_id = w.id JOIN task p ON p.id = c.parent_id
            JOIN workspace pw ON pw.id = p.workspace_id WHERE w.owner_id = target AND pw.owner_id <> target)
 OR EXISTS (SELECT 1 FROM workspace w JOIN task p ON p.workspace_id = w.id JOIN task c ON c.parent_id = p.id
            JOIN workspace cw ON cw.id = c.workspace_id WHERE w.owner_id = target AND cw.owner_id <> target)
    -- task.project_id, both directions
 OR EXISTS (SELECT 1 FROM workspace w JOIN task t ON t.workspace_id = w.id JOIN project p ON p.id = t.project_id
            JOIN workspace pw ON pw.id = p.workspace_id WHERE w.owner_id = target AND pw.owner_id <> target)
 OR EXISTS (SELECT 1 FROM workspace w JOIN project p ON p.workspace_id = w.id JOIN task t ON t.project_id = p.id
            JOIN workspace tw ON tw.id = t.workspace_id WHERE w.owner_id = target AND tw.owner_id <> target)
    -- habit / habit_log in a workspace with a different (or unknown) owner
 OR EXISTS (SELECT 1 FROM habit h JOIN workspace w ON w.id = h.workspace_id
            WHERE h.user_id = target AND w.owner_id <> target)
 OR EXISTS (SELECT 1 FROM workspace w JOIN habit h ON h.workspace_id = w.id
            WHERE w.owner_id = target AND h.user_id IS DISTINCT FROM target)
 OR EXISTS (SELECT 1 FROM habit_log l JOIN workspace w ON w.id = l.workspace_id
            WHERE l.user_id = target AND w.owner_id <> target)
 OR EXISTS (SELECT 1 FROM workspace w JOIN habit_log l ON l.workspace_id = w.id
            WHERE w.owner_id = target AND l.user_id IS DISTINCT FROM target)
    -- habit_log / achievement pointing at a habit with a different owner
 OR EXISTS (SELECT 1 FROM habit_log l JOIN habit h ON h.id = l.habit_id
            WHERE l.user_id = target AND h.user_id IS DISTINCT FROM target)
 OR EXISTS (SELECT 1 FROM habit h JOIN habit_log l ON l.habit_id = h.id
            WHERE h.user_id = target AND l.user_id IS DISTINCT FROM target)
 OR EXISTS (SELECT 1 FROM achievement a JOIN habit h ON h.id = a.habit_id
            WHERE a.user_id = target AND h.user_id IS DISTINCT FROM target)
 OR EXISTS (SELECT 1 FROM habit h JOIN achievement a ON a.habit_id = h.id
            WHERE h.user_id = target AND a.user_id IS DISTINCT FROM target)
    -- non-FK: pomodoro_session.task_id, meeting.project_id (both directions;
    -- the reverse direction uses the indexes created below)
 OR EXISTS (SELECT 1 FROM workspace w JOIN pomodoro_session s ON s.workspace_id = w.id JOIN task t ON t.id = s.task_id
            JOIN workspace tw ON tw.id = t.workspace_id WHERE w.owner_id = target AND tw.owner_id <> target)
 OR EXISTS (SELECT 1 FROM pomodoro_session s JOIN task t ON t.id = s.task_id JOIN workspace tw ON tw.id = t.workspace_id
            JOIN workspace sw ON sw.id = s.workspace_id WHERE tw.owner_id = target AND sw.owner_id <> target)
 OR EXISTS (SELECT 1 FROM workspace w JOIN meeting m ON m.workspace_id = w.id JOIN project p ON p.id = m.project_id
            JOIN workspace pw ON pw.id = p.workspace_id WHERE w.owner_id = target AND pw.owner_id <> target)
 OR EXISTS (SELECT 1 FROM meeting m JOIN project p ON p.id = m.project_id JOIN workspace pw ON pw.id = p.workspace_id
            JOIN workspace mw ON mw.id = m.workspace_id WHERE pw.owner_id = target AND mw.owner_id <> target)
    -- JSON order lists (no FKs). Match the UUID parser Today uses; bound
    -- input before normalizing. Outgoing: our lists, from our workspaces.
 OR EXISTS (
        SELECT 1
        FROM workspace src
        JOIN task_order o ON o.workspace_id = src.id
        CROSS JOIN LATERAL (VALUES (o.priority_ids), (o.today_ids), (o.backlog_ids)) lists(ids)
        CROSS JOIN LATERAL jsonb_array_elements_text(
            CASE WHEN jsonb_typeof(lists.ids) = 'array' THEN lists.ids ELSE '[]'::jsonb END
        ) item(id)
        CROSS JOIN LATERAL (VALUES (CASE WHEN length(item.id) IN (32, 36, 38, 45) THEN
            translate(regexp_replace(item.id, '^urn:uuid:', ''), '{}-', '')
        END)) normalized(id)
        JOIN task t ON t.id = CASE WHEN normalized.id ~ '^[0-9a-fA-F]{32}$' THEN normalized.id::uuid END
        JOIN workspace tgt ON tgt.id = t.workspace_id
        WHERE src.owner_id = target AND tgt.owner_id <> target
    )
    -- Incoming: other accounts' lists naming one of our tasks. There's no
    -- index into JSON, so this scans other lists; it runs per erasure, while
    -- the audit uses the set-based form (see mirror-retention-query.sql).
 OR EXISTS (
        SELECT 1
        FROM task_order o
        JOIN workspace src ON src.id = o.workspace_id
        CROSS JOIN LATERAL (VALUES (o.priority_ids), (o.today_ids), (o.backlog_ids)) lists(ids)
        CROSS JOIN LATERAL jsonb_array_elements_text(
            CASE WHEN jsonb_typeof(lists.ids) = 'array' THEN lists.ids ELSE '[]'::jsonb END
        ) item(id)
        CROSS JOIN LATERAL (VALUES (CASE WHEN length(item.id) IN (32, 36, 38, 45) THEN
            translate(regexp_replace(item.id, '^urn:uuid:', ''), '{}-', '')
        END)) normalized(id)
        JOIN task t ON t.id = CASE WHEN normalized.id ~ '^[0-9a-fA-F]{32}$' THEN normalized.id::uuid END
        JOIN workspace tgt ON tgt.id = t.workspace_id
        WHERE src.owner_id <> target AND tgt.owner_id = target
    );
$$;

-- The reverse non-FK checks start from a task or project id.
CREATE INDEX IF NOT EXISTS pomodoro_session_task_idx ON pomodoro_session(task_id) WHERE task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS meeting_project_idx ON meeting(project_id) WHERE project_id IS NOT NULL;
-- The other per-account checks run while the erasure holds the account row:
-- index the joins that had none (existing workspace indexes are partial on
-- deleted_at IS NULL, and these checks must also see tombstones).
CREATE INDEX IF NOT EXISTS habit_log_workspace_idx ON habit_log(workspace_id) WHERE workspace_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS achievement_habit_idx ON achievement(habit_id) WHERE habit_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS habit_any_workspace_idx ON habit(workspace_id) WHERE workspace_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS project_any_workspace_idx ON project(workspace_id);

-- `known_foreign_ref`: the audit computes cross-account references for every
-- account in one set-based pass and passes the answer in; the erasure leaves
-- it NULL so it's checked for this one account, under its locks.
CREATE FUNCTION agent_mirror_retention_hold(target uuid, known_foreign_ref boolean DEFAULT NULL) RETURNS text
LANGUAGE sql STABLE AS $$
SELECT COALESCE((
    SELECT CASE
        -- More than the effective entitlement: former paid/dashboard writes
        -- are not necessarily part of a limited mirror.
        WHEN s.user_id IS NULL THEN 'subscription_unknown'
        WHEN s.plan <> 'free' OR COALESCE(s.feature_overrides @> '{"sync":true}', false)
            OR COALESCE(s.feature_overrides @> '{"dashboard":true}', false) THEN 'full_sync_or_dashboard'
        WHEN EXISTS (SELECT 1 FROM agent g WHERE g.user_id = a.user_id AND g.revoked_at IS NULL)
            THEN 'active_grant'
        WHEN a.drain_until IS NULL THEN 'no_drain'
        WHEN a.drained_at IS NULL AND a.drain_until > statement_timestamp() THEN 'awaiting_download'
        WHEN a.agent_sync_device_id IS NULL OR a.drain_receipt IS NULL OR a.drained_at IS NULL
            OR a.drained_at >= a.drain_until THEN 'no_confirmed_download'
        WHEN a.drain_recovery_epoch IS DISTINCT FROM a.sync_epoch THEN 'epoch_recovery_unproven'
        -- Policy: 7 days after the device confirmed the final download.
        WHEN a.drained_at + interval '168 hours' > statement_timestamp() THEN 'retention_open'
        WHEN EXISTS (
            SELECT 1 FROM workspace w JOIN workspace_member m ON m.workspace_id = w.id
            WHERE w.owner_id = a.user_id AND m.user_id <> a.user_id
        ) OR EXISTS (
            SELECT 1 FROM workspace_member m JOIN workspace w ON w.id = m.workspace_id
            WHERE m.user_id = a.user_id AND w.owner_id <> a.user_id
        ) THEN 'shared_workspace'
        WHEN COALESCE(known_foreign_ref, agent_mirror_has_foreign_ref(a.user_id)) THEN 'foreign_reference'
        WHEN EXISTS (SELECT 1 FROM agent_mirror_rows r WHERE r.user_id = a.user_id AND NOT r.agent_mirror)
            THEN 'ownership_unproven'
        WHEN NOT EXISTS (SELECT 1 FROM agent_mirror_rows r WHERE r.user_id = a.user_id)
            THEN 'empty'
        ELSE 'provenance_confirmed'
    END
    FROM agent_sync a
    LEFT JOIN subscription s ON s.user_id = a.user_id
    WHERE a.user_id = target
), 'no_agent_sync');
$$;
