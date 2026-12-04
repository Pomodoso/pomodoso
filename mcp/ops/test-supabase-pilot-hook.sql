-- Run only against a disposable local Auth fixture with these UUIDs.
\set ON_ERROR_STOP on
\set pilot_user 10000000-0000-4000-8000-000000000001
\set pilot_client 20000000-0000-4000-8000-000000000001
\set audience https://mcp-pilot.example.invalid/mcp
\ir supabase-pilot-hook.sql

DO $$
BEGIN
    IF pg_catalog.has_function_privilege('authenticated', 'pomodoso_mcp_pilot.access_token(jsonb)', 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon', 'pomodoso_mcp_pilot.access_token(jsonb)', 'EXECUTE') THEN
        RAISE EXCEPTION 'non-Auth roles could invoke the pilot hook';
    END IF;
END
$$;

SET ROLE supabase_auth_admin;
DO $$
DECLARE
    test_user text := '10000000-0000-4000-8000-000000000001';
    test_client text := '20000000-0000-4000-8000-000000000001';
    expected_audience text := 'https://mcp-pilot.example.invalid/mcp';
    original jsonb := pg_catalog.jsonb_build_object('sub', test_user, 'role', 'authenticated', 'aud', 'authenticated', 'iat', 42, 'client_id', test_client);
    v jsonb;
    res jsonb;
BEGIN
    res := pomodoso_mcp_pilot.access_token(pg_catalog.jsonb_build_object('user_id', test_user, 'claims', original));
    IF res -> 'claims' IS DISTINCT FROM pg_catalog.jsonb_set(original, '{aud}', pg_catalog.to_jsonb(expected_audience)) THEN
        RAISE EXCEPTION 'pilot token must change only the audience';
    END IF;

    FOREACH v IN ARRAY ARRAY[
        original - 'client_id',
        pg_catalog.jsonb_set(original, '{client_id}', '"20000000-0000-4000-8000-000000000002"'),
        pg_catalog.jsonb_set(original, '{sub}', '"10000000-0000-4000-8000-000000000002"'),
        pg_catalog.jsonb_set(original, '{role}', '"service_role"')
    ] LOOP
        res := pomodoso_mcp_pilot.access_token(pg_catalog.jsonb_build_object('user_id', test_user, 'claims', v));
        IF res -> 'claims' IS DISTINCT FROM v THEN
            RAISE EXCEPTION 'non-pilot claims must remain unchanged';
        END IF;
    END LOOP;
    res := pomodoso_mcp_pilot.access_token(pg_catalog.jsonb_build_object('user_id', '10000000-0000-4000-8000-000000000002', 'claims', original));
    IF res -> 'claims' IS DISTINCT FROM original THEN
        RAISE EXCEPTION 'non-pilot user claims must remain unchanged';
    END IF;
END
$$;
RESET ROLE;
