WITH classified AS (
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
        WHEN a.drained_at + interval '720 hours' > statement_timestamp() THEN 'retention_open'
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
    LEFT JOIN agent_mirror_foreign_ref_accounts foreign_refs ON foreign_refs.user_id = a.user_id
)
SELECT reason, count(*) AS accounts
FROM classified
GROUP BY reason
ORDER BY reason;
