-- Install the function only. This does not enable it as a Supabase hook.
-- Run first in a disposable database with fixture roles. This script belongs
-- in the Supabase Auth database, not the Pomodoso backend database.
-- psql -v pilot_user=... -v pilot_client=... -v audience=https://.../mcp -f ...
\set ON_ERROR_STOP on
BEGIN;
SELECT pg_catalog.set_config('pomodoso_pilot.user_id', (:'pilot_user')::uuid::text, true) AS installed_user,
       pg_catalog.set_config('pomodoso_pilot.client_id', (:'pilot_client')::uuid::text, true) AS installed_client,
       pg_catalog.set_config('pomodoso_pilot.audience', :'audience', true) AS installed_audience
\gset
CREATE SCHEMA IF NOT EXISTS pomodoso_mcp_pilot;
REVOKE ALL ON SCHEMA pomodoso_mcp_pilot FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA pomodoso_mcp_pilot TO supabase_auth_admin;

DO $install$
DECLARE
    test_user text := pg_catalog.current_setting('pomodoso_pilot.user_id');
    test_client text := pg_catalog.current_setting('pomodoso_pilot.client_id');
    audience text := pg_catalog.current_setting('pomodoso_pilot.audience');
BEGIN
    IF test_user = '00000000-0000-0000-0000-000000000000'
       OR test_client = '00000000-0000-0000-0000-000000000000'
       OR audience !~ '^https://[a-z0-9.-]+(:[0-9]+)?/mcp$' THEN
        RAISE EXCEPTION 'Set a non-nil pilot user and client UUID and canonical HTTPS /mcp audience';
    END IF;
    EXECUTE pg_catalog.format($ddl$
        CREATE OR REPLACE FUNCTION pomodoso_mcp_pilot.access_token(event jsonb)
        RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = ''
        AS $body$
            SELECT pg_catalog.jsonb_build_object('claims', CASE
                WHEN event ->> 'user_id' = %1$L
                 AND event #>> '{claims,sub}' = %1$L
                 AND event #>> '{claims,client_id}' = %2$L
                 AND event #>> '{claims,role}' = 'authenticated'
                THEN pg_catalog.jsonb_set(event -> 'claims', '{aud}', pg_catalog.to_jsonb(%3$L::text))
                ELSE event -> 'claims'
            END)
        $body$
    $ddl$, test_user, test_client, audience);
END
$install$;

REVOKE ALL ON FUNCTION pomodoso_mcp_pilot.access_token(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pomodoso_mcp_pilot.access_token(jsonb) TO supabase_auth_admin;
COMMIT;
