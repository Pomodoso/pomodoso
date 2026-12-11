-- Install only: enabling this hook is a separate dashboard operation.
-- Use in the Pomodoso Auth project only while its OAuth Server is reserved
-- for MCP. First-party sessions and non-OAuth tokens must remain unchanged.
BEGIN;
CREATE SCHEMA pomodoso_mcp_auth;
REVOKE ALL ON SCHEMA pomodoso_mcp_auth FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA pomodoso_mcp_auth TO supabase_auth_admin;

CREATE FUNCTION pomodoso_mcp_auth.access_token(event jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object('claims', CASE
    WHEN event ->> 'authentication_method' IN ('oauth_provider/authorization_code', 'token_refresh')
     AND event #>> '{claims,client_id}' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
     AND event #>> '{claims,client_id}' <> '00000000-0000-0000-0000-000000000000'
     AND event #>> '{claims,sub}' = event ->> 'user_id'
     AND event #>> '{claims,role}' = 'authenticated'
     AND event #>> '{claims,aud}' = 'authenticated'
     AND (event #> '{claims,is_anonymous}') IS DISTINCT FROM 'true'::jsonb
    THEN pg_catalog.jsonb_set(event -> 'claims', '{aud}', pg_catalog.to_jsonb('https://mcp.pomodoso.com/mcp'::text))
    ELSE event -> 'claims'
  END);
$$;

REVOKE ALL ON FUNCTION pomodoso_mcp_auth.access_token(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pomodoso_mcp_auth.access_token(jsonb) TO supabase_auth_admin;
COMMIT;
