-- Run on a fresh isolated PostgreSQL server, never on a Supabase project.
\set ON_ERROR_STOP on
DO $$
BEGIN
    IF current_database() <> 'pomodoso_mcp_e2e_auth_hook' THEN
        RAISE EXCEPTION 'expected disposable pomodoso_mcp_e2e_auth_hook database';
    END IF;
END
$$;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE supabase_auth_admin;
\ir supabase-mcp-audience.sql

DO $$
BEGIN
    IF pg_catalog.has_function_privilege('authenticated', 'pomodoso_mcp_auth.access_token(jsonb)', 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon', 'pomodoso_mcp_auth.access_token(jsonb)', 'EXECUTE') THEN
        RAISE EXCEPTION 'non-Auth roles could invoke the hook';
    END IF;
END
$$;

SET ROLE supabase_auth_admin;
DO $$
DECLARE
    uid text := '10000000-0000-4000-8000-000000000001';
    claims jsonb := jsonb_build_object('sub', uid, 'role', 'authenticated', 'aud', 'authenticated', 'iat', 42,
                                      'client_id', '20000000-0000-4000-8000-000000000001', 'is_anonymous', false);
    expected jsonb := jsonb_set(claims, '{aud}', to_jsonb('https://mcp.pomodoso.com/mcp'::text));
    event jsonb := jsonb_build_object('user_id', uid, 'claims', claims, 'authentication_method', 'oauth_provider/authorization_code');
    untouched jsonb;
BEGIN
    IF pomodoso_mcp_auth.access_token(event) -> 'claims' IS DISTINCT FROM expected
       OR pomodoso_mcp_auth.access_token(event || '{"authentication_method":"token_refresh"}') -> 'claims' IS DISTINCT FROM expected THEN
        RAISE EXCEPTION 'OAuth code and refresh must change only the audience';
    END IF;
    FOREACH untouched IN ARRAY ARRAY[
        (event || '{"authentication_method":"password"}'),
        (event || '{"authentication_method":"oauth"}'),
        (event || '{"authentication_method":"token_refresh"}' || jsonb_build_object('claims', claims - 'client_id')),
        jsonb_set(event, '{claims,client_id}', '"invalid"'),
        jsonb_set(event, '{claims,client_id}', '"00000000-0000-0000-0000-000000000000"'),
        jsonb_set(event, '{claims,role}', '"anon"'),
        jsonb_set(event, '{claims,is_anonymous}', 'true'),
        jsonb_set(event, '{claims,aud}', '"another-audience"'),
        jsonb_set(event, '{user_id}', '"10000000-0000-4000-8000-000000000002"')
    ] LOOP
        IF pomodoso_mcp_auth.access_token(untouched) -> 'claims' IS DISTINCT FROM untouched -> 'claims' THEN
            RAISE EXCEPTION 'non-MCP token claims must remain unchanged';
        END IF;
    END LOOP;
END
$$;
RESET ROLE;
DROP SCHEMA pomodoso_mcp_auth CASCADE;
DROP ROLE supabase_auth_admin, authenticated, anon;
