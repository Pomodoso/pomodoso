-- Aggregate holds per account. The per-account rules live in
-- agent_mirror_retention_hold() (migration 038), shared with the guarded
-- erasure. Only the cross-account reference set is computed here, once for
-- all accounts (037 view plus JSON order edges); the fixture checks it agrees
-- with the per-account form the erasure uses.
WITH order_edges AS (
    SELECT src.owner_id AS source_owner, tgt.owner_id AS target_owner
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
    WHERE src.owner_id <> tgt.owner_id
), foreign_refs AS (
    SELECT user_id FROM agent_mirror_foreign_ref_accounts
    UNION SELECT source_owner FROM order_edges
    UNION SELECT target_owner FROM order_edges
)
SELECT reason, count(*) AS accounts
FROM (
    SELECT agent_mirror_retention_hold(a.user_id, f.user_id IS NOT NULL) AS reason
    FROM agent_sync a
    LEFT JOIN foreign_refs f ON f.user_id = a.user_id
) classified
GROUP BY reason
ORDER BY reason;
