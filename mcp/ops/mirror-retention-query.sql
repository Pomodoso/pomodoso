WITH order_edges AS (
    -- Generic sync stores three JSON lists without FKs. A legacy row can
    -- point at another account's task even when neither workspace is shared.
    SELECT source.owner_id AS source_owner, target.owner_id AS target_owner
    FROM task_order o
    JOIN workspace source ON source.id = o.workspace_id
    CROSS JOIN LATERAL (VALUES (o.priority_ids), (o.today_ids), (o.backlog_ids)) lists(ids)
    CROSS JOIN LATERAL jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(lists.ids) = 'array' THEN lists.ids ELSE '[]'::jsonb END
    ) item(id)
    -- Match the UUID parser used by Today, not just canonical stored UUIDs.
    -- Bound input before normalization; malformed values never reach the cast.
    CROSS JOIN LATERAL (VALUES (CASE WHEN length(item.id) IN (32,36,38,45) THEN
        translate(regexp_replace(item.id, '^urn:uuid:', ''), '{}-', '')
    END)) normalized(id)
    JOIN task t ON t.id = CASE
        WHEN normalized.id ~ '^[0-9a-fA-F]{32}$' THEN normalized.id::uuid END
    JOIN workspace target ON target.id = t.workspace_id
    WHERE source.owner_id <> target.owner_id
), foreign_ref_accounts AS (
    SELECT user_id FROM agent_mirror_foreign_ref_accounts
    UNION SELECT source_owner FROM order_edges
    UNION SELECT target_owner FROM order_edges
), classified AS (
    SELECT CASE
        -- Require more than the effective entitlement: former paid/dashboard
        -- writes are not necessarily part of a limited mirror.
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
        WHEN a.drained_at + interval '168 hours' > statement_timestamp() THEN 'retention_open'
        WHEN EXISTS (
            SELECT 1 FROM workspace w JOIN workspace_member m ON m.workspace_id = w.id
            WHERE w.owner_id = a.user_id AND m.user_id <> a.user_id
        ) OR EXISTS (
            SELECT 1 FROM workspace_member m JOIN workspace w ON w.id = m.workspace_id
            WHERE m.user_id = a.user_id AND w.owner_id <> a.user_id
        ) THEN 'shared_workspace'
        WHEN foreign_refs.user_id IS NOT NULL THEN 'foreign_reference'
        WHEN EXISTS (SELECT 1 FROM agent_mirror_rows r WHERE r.user_id = a.user_id AND NOT r.agent_mirror)
            THEN 'ownership_unproven'
        WHEN NOT EXISTS (SELECT 1 FROM agent_mirror_rows r WHERE r.user_id = a.user_id)
            THEN 'empty'
        ELSE 'provenance_confirmed'
    END AS reason
    FROM agent_sync a
    LEFT JOIN subscription s ON s.user_id = a.user_id
    LEFT JOIN foreign_ref_accounts foreign_refs ON foreign_refs.user_id = a.user_id
)
SELECT reason, count(*) AS accounts
FROM classified
GROUP BY reason
ORDER BY reason;
