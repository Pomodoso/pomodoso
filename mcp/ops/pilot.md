# Single-account OAuth pilot using production Supabase Auth

This is not a public launch. Use the existing Auth project, a dedicated test identity, a disposable Pomodoso database, and a separate backend/web/MCP deployment from `mcp`. Never run the `mcp` branch against the live Pomodoso database.

## Before touching the Auth project

- Run the local pairing and remote OAuth fixture checks. Confirm the production app remains unchanged. Keep `VITE_MCP_LAUNCHED=false` everywhere in this pilot.
- Prepare an HTTPS pilot web URL, API origin, and canonical HTTPS MCP URL ending in `/mcp`. Build the pilot web with the real Supabase URL and public anon key, `VITE_API_URL` pointing to the **pilot** API, and `VITE_AGENTS_ENABLED=true`. Do not copy production billing/email/service-role credentials into the pilot.
- Have the site operator route **only** the existing Site URL’s `/oauth/consent` path to the pilot’s `/oauth/consent`, preserving `authorization_id` and not caching the result. A temporary exact-path redirect to the trusted pilot origin works and avoids serving preview assets from the production origin. Leave the Site URL, normal sign-in routes, and existing redirect allowlist unchanged. Use password sign-in on the dedicated test account so no new browser-auth redirect is required. Do not merge `mcp` into `main` for the pilot.
- Inspect any existing Supabase Custom Access Token hook before changing it. If one already exists, do not replace it; the pilot claim rewrite would have to be composed with it and tested separately. Validate that the project uses an asymmetric signing key available in the configured JWKS. Keep copies of the existing OAuth/DCR/authorization path and hook settings for rollback.

## OAuth setup after operator approval

1. In Supabase Auth → OAuth Server, enable the OAuth server and dynamic client registration and set Authorization Path to `/oauth/consent`. Leave Site URL untouched. Keep the pilot backend’s agents flag off until the next steps are configured.
2. Use discovery to register **one** public PKCE test client with a controlled redirect URI. Record its client UUID and the test user’s UUID. This pilot does not authorize other DCR clients. Do not share the client’s tokens or the test account credentials in logs or chat.
3. Install `supabase-pilot-hook.sql` **in the Supabase Auth database**, using `psql -v pilot_user=... -v pilot_client=... -v audience=https://<pilot-mcp>/mcp -f mcp/ops/supabase-pilot-hook.sql`. The SQL installs the function but does not enable it. Run the same script first against a disposable local Auth fixture. Only then select `pomodoso_mcp_pilot.access_token` in the Custom Access Token hook settings. The hook changes only `aud` on OAuth tokens for the particular test user and client; it copies all other claims unchanged, including on ordinary sign-ins.
4. On the pilot Rust API set `SUPABASE_URL` to the existing Auth project; set `AGENTS_ENABLED=true`, `AGENTS_PILOT_USER_ID`, `AGENTS_OAUTH_PILOT_CLIENT_ID`, `AGENTS_OAUTH_ANON_KEY` (publishable or anon key only), and `AGENTS_OAUTH_AUDIENCE` to the hook’s exact MCP URL. Set the remote MCP’s issuer to the same Auth URL plus `/auth/v1`, resource to the audience, and API origin to the pilot API. Never enable the production Pomodoso backend’s agents flag for this test.

## Checks and rollback

- Verify an unrelated account can still sign in normally and cannot preview consent or access pilot agent routes. Confirm the pilot account’s ordinary login JWT still has audience `authenticated` and is not an agent credential. Keep OAuth codes, credentials, JWTs, and real user details out of output.
- Test remote authorize with PKCE, deny (no grant), approve selected scopes, data calls, and revoke. Reconnect with the same OAuth client: the new grant works, the old JWT does not. Repeat Free quota and Pro cases with the dedicated account in the disposable Pomodoso database. Confirm stdio still pairs and the shared quota is enforced. A fixture result is not evidence that these managed-Supabase tests passed.
- When finished, revoke the test grant and stop the pilot service. Restore the previous DCR/OAuth/Authorization Path and hook settings before removing the pilot route. Disable the custom hook in the dashboard **before** removing its function. The pilot installation does not change ordinary production JWT settings, Site URL, or product data.
