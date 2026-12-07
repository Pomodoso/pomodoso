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
FROM generate_series(1, 25) AS s(i);

INSERT INTO subscription (user_id, plan, feature_overrides)
SELECT id, CASE WHEN right(id::text, 2) = '02' THEN 'pro' ELSE 'free' END,
       CASE right(id::text, 2)
           WHEN '03' THEN '{"sync":true}'::jsonb
           WHEN '04' THEN '{"dashboard":true}'::jsonb
           ELSE '{}'::jsonb
       END
FROM "user" WHERE right(id::text, 2) <> '01';

INSERT INTO agent_sync (user_id, agent_sync_device_id, drain_until, drained_at, drain_receipt, drain_recovery_epoch)
SELECT id, id,
       CASE right(id::text, 2)
           WHEN '06' THEN NULL
           WHEN '07' THEN now() + interval '1 day'
           WHEN '14' THEN now() + interval '1 day'
           ELSE now() - interval '1 day'
       END,
       CASE WHEN right(id::text, 2) = '14' THEN now() - interval '2 days'
            -- Either side of the 7-day (168 h) retention wait.
            WHEN right(id::text, 2) = '24' THEN now() - interval '8 days'
            WHEN right(id::text, 2) = '25' THEN now() - interval '6 days'
            WHEN right(id::text, 2) IN ('08','09','10','11','12','13','15','16','18','19','20','21','22','23') THEN now() - interval '31 days' END,
       CASE WHEN right(id::text, 2) IN ('08','10','11','12','13','14','15','16','18','19','20','21','22','23','24','25') THEN id END,
       CASE WHEN right(id::text, 2) IN ('08','10','11','12','14','15','16','18','19','20','21','22','23','24','25') THEN 0 END
FROM "user";

INSERT INTO agent (id, user_id, name, token_hash, scopes)
SELECT id, id, 'Fixture', decode(repeat('00', 32), 'hex'), ARRAY['tasks:read']
FROM "user" WHERE right(id::text, 2) = '05';

INSERT INTO workspace (id, owner_id, name)
SELECT id, id, 'Shared fixture' FROM "user" WHERE right(id::text, 2) = '08';
INSERT INTO workspace_member (workspace_id, user_id)
VALUES ('ba010000-0000-4000-8000-000000000008', 'ba010000-0000-4000-8000-000000000001');

INSERT INTO user_setting (user_id, key, value)
VALUES ('ba010000-0000-4000-8000-000000000010', 'cloud', '0');
SET LOCAL pomodoso.agent_mirror_owner = 'ba010000-0000-4000-8000-000000000010';
UPDATE user_setting SET value = '1' WHERE key = 'cloud';
INSERT INTO user_setting (user_id, key, value)
VALUES ('ba010000-0000-4000-8000-000000000010', 'protected_on_full_write', '0');
SET LOCAL pomodoso.agent_mirror_owner = '';
UPDATE user_setting SET value = '1' WHERE key = 'protected_on_full_write';

SET LOCAL pomodoso.agent_mirror_owner = 'ba010000-0000-4000-8000-000000000011';
INSERT INTO workspace (id, owner_id, name) VALUES (
    'bf010000-0000-4000-8000-000000000011', 'ba010000-0000-4000-8000-000000000011', 'Limited mirror');
INSERT INTO workspace_member (workspace_id, user_id) VALUES (
    'bf010000-0000-4000-8000-000000000011', 'ba010000-0000-4000-8000-000000000011');
INSERT INTO task (id, workspace_id, title) VALUES (
    'ce010000-0000-4000-8000-000000000011', 'bf010000-0000-4000-8000-000000000011', 'Limited task');
INSERT INTO user_setting (user_id, key, value) VALUES
    ('ba010000-0000-4000-8000-000000000011', 'limited', '0'),
    ('ba010000-0000-4000-8000-000000000010', 'mismatched_account', '0');
SET LOCAL pomodoso.agent_mirror_owner = '';
SET LOCAL pomodoso.agent_mirror_owner = 'ba010000-0000-4000-8000-000000000024';
INSERT INTO user_setting (user_id, key, value) VALUES ('ba010000-0000-4000-8000-000000000024', 'limited', '0');
SET LOCAL pomodoso.agent_mirror_owner = 'ba010000-0000-4000-8000-000000000025';
INSERT INTO user_setting (user_id, key, value) VALUES ('ba010000-0000-4000-8000-000000000025', 'limited', '0');
SET LOCAL pomodoso.agent_mirror_owner = '';
DO $$
BEGIN
    IF (SELECT count(*) FROM agent_mirror_rows WHERE user_id = 'ba010000-0000-4000-8000-000000000011' AND agent_mirror) <> 4
       OR EXISTS (SELECT 1 FROM agent_mirror_rows WHERE user_id = 'ba010000-0000-4000-8000-000000000010' AND agent_mirror) THEN
        RAISE EXCEPTION 'limited provenance wrongly set or adopted';
    END IF;
END $$;

INSERT INTO workspace (id, owner_id, name) SELECT id, id, 'Legacy workspace'
FROM "user" WHERE right(id::text, 2) IN ('15','16');
INSERT INTO project (id, workspace_id, name) VALUES (
    'de010000-0000-4000-8000-000000000015', 'ba010000-0000-4000-8000-000000000015', 'Inbound legacy reference');
INSERT INTO task (id,workspace_id,title,project_id) VALUES (
    'ce010000-0000-4000-8000-000000000016', 'ba010000-0000-4000-8000-000000000016', 'Foreign project', 'de010000-0000-4000-8000-000000000015');

-- Test all three lists independently, using UUID variants read by Today,
-- tombstones, and a legacy non-array beside an array. Both sides are held.
INSERT INTO workspace (id, owner_id, name) SELECT id, id, 'Order workspace'
FROM "user" WHERE right(id::text, 2) BETWEEN '18' AND '23';
INSERT INTO task (id, workspace_id, title, deleted_at) SELECT
    ('ce010000-0000-4000-8000-' || right(id::text, 12))::uuid, id, 'Foreign order target', now()
FROM "user" WHERE right(id::text, 2) IN ('18','20','22');
INSERT INTO task_order (workspace_id, priority_ids, today_ids, backlog_ids) VALUES
    ('ba010000-0000-4000-8000-000000000019', '["CE010000000040008000000000000018",null,"garbage"]', '{}', '[]'),
    ('ba010000-0000-4000-8000-000000000021', '[]', '["{ce010000-0000-4000-8000-000000000020}"]', '[]'),
    ('ba010000-0000-4000-8000-000000000023', '[]', '[]', '["urn:uuid:ce010000-0000-4000-8000-000000000022"]');

-- A same-account reference across workspaces (plus a missing task) must
-- not move account 11 out of provenance_confirmed.
SET LOCAL pomodoso.agent_mirror_owner = 'ba010000-0000-4000-8000-000000000011';
INSERT INTO workspace (id, owner_id, name) VALUES (
    'bf010001-0000-4000-8000-000000000011', 'ba010000-0000-4000-8000-000000000011', 'Second limited workspace');
INSERT INTO task_order (workspace_id, today_ids) VALUES (
    'bf010001-0000-4000-8000-000000000011', '["ce010000-0000-4000-8000-000000000011","ce010000-0000-4000-8000-000000000099"]');
SET LOCAL pomodoso.agent_mirror_owner = '';

\ir mirror-retention-query.sql
ROLLBACK;
