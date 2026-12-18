-- One-off Kanban repair. Use a fresh psql session and pause writes first.
-- Precondition: verify agents_available_for(user) is true in the running backend
-- (agents enabled, pilot unrestricted or this user), or pause sync on every
-- device and let in-flight pulls finish. SQL cannot see this runtime config.
-- The account lock serializes only with pulls taking that lock; without agents,
-- pulls not requesting time_tombstones can advance their cursor past this repair.
-- Preview (default): psql -X -v user_id=UUID -v installation_id=UUID -f fix-kanban-status-options.sql
-- After reviewing the preview, add -v apply=true BEFORE -f to apply.
-- Or set user_id and installation_id with \set in psql before \i.
-- 018/039: the trigger stamps server_updated_at with clock_timestamp().
-- Advance LWW by at least 1 ms (client precision), even for fast device clocks.
-- 035: this is NOT an agent sync. stamp_agent_mirror_user_row clears agent_mirror
-- on both the installation and touched records. This blocks automatic Free mirror
-- retirement (038); don't impersonate an agent to preserve provenance.
\set ON_ERROR_STOP on
\if :{?apply}
\else
  \set apply false
\endif

BEGIN READ ONLY;
SELECT (SELECT count(*) FROM plugin
        WHERE user_id = :'user_id' AND id = :'installation_id' AND updated_at > now()) AS future_plugins,
       (SELECT count(*) FROM plugin_record
        WHERE user_id = :'user_id' AND plugin_id = :'installation_id'
          AND collection = 'card' AND updated_at > now()) AS future_cards;

SELECT slug, deleted_at, settings->'options:card.status' AS current_options
FROM plugin WHERE user_id = :'user_id' AND id = :'installation_id';

SELECT data->>'status' AS before_status,
       CASE data->>'status' WHEN 'todo' THEN 'backlog' WHEN 'doing' THEN 'todo'
            WHEN 'done' THEN 'doing' WHEN 'backlog' THEN 'done' END AS expected_status,
       count(*) AS cards, count(deleted_at) AS tombstones
FROM plugin_record
WHERE user_id = :'user_id' AND plugin_id = :'installation_id' AND collection = 'card'
GROUP BY 1 ORDER BY 1;
ROLLBACK;

\if :apply
BEGIN;
SET LOCAL lock_timeout = '5s';
-- Pass quoted psql parameters into the dollar-quoted block.
SELECT set_config('repair.owner', :'user_id', true), set_config('repair.installation', :'installation_id', true);

DO $$
DECLARE
    owner_id uuid := current_setting('repair.owner')::uuid;
    installation uuid := current_setting('repair.installation')::uuid;
    opts jsonb;
    corrected jsonb;
    expected jsonb;
    actual jsonb;
BEGIN
    -- Same lock order as agent_sync::lock_account, then the parent and its cards.
    PERFORM id FROM "user" WHERE id = owner_id FOR NO KEY UPDATE;
    SELECT settings->'options:card.status' INTO opts FROM plugin
    WHERE user_id = owner_id AND id = installation AND slug = 'kanban' AND deleted_at IS NULL
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'No live Kanban installation for this user and id'; END IF;

    IF (SELECT jsonb_agg(opt - 'color' ORDER BY pos)
        FROM jsonb_array_elements(opts) WITH ORDINALITY AS o(opt, pos)) IS DISTINCT FROM
       '[{"value":"todo","label":"Backlog"}, {"value":"doing","label":"To do"},
         {"value":"done","label":"In progress"}, {"value":"backlog","label":"Done"}]'::jsonb THEN
        RAISE EXCEPTION 'Unexpected Kanban options or already repaired';
    END IF;

    -- Only replace the id: keep each visual column's label, position and current color.
    SELECT jsonb_agg(jsonb_set(opt, '{value}', to_jsonb((ARRAY['backlog','todo','doing','done'])[pos])) ORDER BY pos)
    INTO corrected FROM jsonb_array_elements(opts) WITH ORDINALITY AS o(opt, pos);

    PERFORM 1 FROM plugin_record
    WHERE user_id = owner_id AND plugin_id = installation AND collection = 'card' FOR UPDATE;

    IF EXISTS (SELECT FROM plugin_record WHERE user_id = owner_id AND plugin_id = installation
               AND collection = 'card' AND coalesce(data->>'status', '') NOT IN ('todo','doing','done','backlog')) THEN
        RAISE EXCEPTION 'Missing or unexpected card status';
    END IF;

    -- Derive expected counts independently from the old/new columns, including tombstones.
    SELECT jsonb_object_agg(new_status, counts) INTO expected FROM (
        SELECT corrected->(pos::int - 1)->>'value' AS new_status,
               jsonb_build_array(count(*), count(deleted_at)) AS counts
        FROM plugin_record JOIN jsonb_array_elements(opts) WITH ORDINALITY AS o(opt, pos)
          ON opt->>'value' = data->>'status'
        WHERE user_id = owner_id AND plugin_id = installation AND collection = 'card'
        GROUP BY pos
    ) AS projected;

    UPDATE plugin SET settings = jsonb_set(settings, '{options:card.status}', corrected),
        updated_at = greatest(now(), updated_at + interval '1 millisecond')
    WHERE user_id = owner_id AND id = installation;

    UPDATE plugin_record SET data = jsonb_set(data, '{status}', to_jsonb(CASE data->>'status'
        WHEN 'todo' THEN 'backlog' WHEN 'doing' THEN 'todo'
        WHEN 'done' THEN 'doing' WHEN 'backlog' THEN 'done' END)),
        updated_at = greatest(now(), updated_at + interval '1 millisecond')
    WHERE user_id = owner_id AND plugin_id = installation AND collection = 'card';

    SELECT jsonb_object_agg(status, counts) INTO actual FROM (
        SELECT data->>'status' AS status, jsonb_build_array(count(*), count(deleted_at)) AS counts
        FROM plugin_record WHERE user_id = owner_id AND plugin_id = installation AND collection = 'card'
        GROUP BY 1
    ) AS saved;
    IF actual IS DISTINCT FROM expected THEN
        RAISE EXCEPTION 'Counts mismatch: expected %, got %', expected, actual;
    END IF;
    RAISE NOTICE 'Verified status: [total, tombstones] = %', actual;
END $$;
COMMIT;
\endif
