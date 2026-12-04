-- Fixtures for audit-mirror-retention.sql. Only run in an empty disposable DB
-- with Pomodoso migrations applied; transaction rolls back every fixture.
\set ON_ERROR_STOP on
BEGIN;
DO $$
BEGIN
    IF current_database() NOT LIKE 'pomodoso_mcp_e2e_%'
       OR EXISTS (SELECT 1 FROM "user") THEN
        RAISE EXCEPTION 'expected an empty disposable pomodoso_mcp_e2e_* database';
    END IF;
END $$;

INSERT INTO "user" (id, email, name)
SELECT ('ba010000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
       'retention' || i || '@example.test', 'Fixture'
FROM generate_series(1, 10) AS s(i);

INSERT INTO subscription (user_id, plan, feature_overrides)
SELECT id, CASE WHEN right(id::text, 2) = '02' THEN 'pro' ELSE 'free' END,
       CASE right(id::text, 2)
           WHEN '03' THEN '{"sync":true}'::jsonb
           WHEN '04' THEN '{"dashboard":true}'::jsonb
           ELSE '{}'::jsonb
       END
FROM "user" WHERE right(id::text, 2) <> '01';

INSERT INTO agent_sync (user_id, agent_sync_device_id, drain_until, drained_at, drain_receipt)
SELECT id, id,
       CASE right(id::text, 2)
           WHEN '06' THEN NULL
           WHEN '07' THEN now() + interval '1 day'
           ELSE now() - interval '1 day'
       END,
       CASE WHEN right(id::text, 2) IN ('08','09','10') THEN now() - interval '2 days' END,
       CASE WHEN right(id::text, 2) IN ('08','10') THEN id END
FROM "user";

INSERT INTO agent (id, user_id, name, token_hash, scopes)
SELECT id, id, 'Fixture', decode(repeat('00', 32), 'hex'), ARRAY['tasks:read']
FROM "user" WHERE right(id::text, 2) = '05';

INSERT INTO workspace (id, owner_id, name)
SELECT id, id, 'Shared fixture' FROM "user" WHERE right(id::text, 2) = '08';
INSERT INTO workspace_member (workspace_id, user_id)
VALUES ('ba010000-0000-4000-8000-000000000008', 'ba010000-0000-4000-8000-000000000001');

\ir mirror-retention-query.sql
ROLLBACK;
