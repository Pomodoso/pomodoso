# Pomodoso MCP

This workspace contains the shared MCP tool definitions and both transport bundles. For end-user setup, see [pomodoso.com/mcp](https://pomodoso.com/mcp) once the service is launched. The [release runbook](ops/release.md) in the source checkout covers paired deployment and publication. The commands below are for local development.

```sh
pnpm --filter @pomodoso/mcp test
pnpm --filter @pomodoso/mcp build
node mcp/dist/cli.cjs --help
```

To drive the executable from an MCP client, use `node` with the absolute path to `mcp/dist/cli.cjs`. Supply `POMODOSO_API_URL` (the staging backend origin or a local loopback origin) and `POMODOSO_AGENT_TOKEN` (a scoped token issued by that backend) via the client's secret environment configuration. Don't put tokens in command arguments, committed client configuration, or prompts. The test suite also runs the tool server against a fake backend without credentials.

Once browser approval is available on the test backend, run `node mcp/dist/cli.cjs connect --name "My MCP client"`. Open the printed Pomodoso approval URL and enter the verification code. On Unix the approved credential is stored at `~/.config/pomodoso/mcp-default.json` (0600), bound to that API origin. Use the same `--profile NAME` for setup and stdio to connect a different account. Profiles are never overwritten. On Windows, use the client’s secret environment configuration instead of file-based pairing.

The executable reserves stdout for MCP messages; diagnostics go to stderr. This package does not enable agents on any backend.

Task changes require `tasks:write`. Creating, editing, changing status, moving and scheduling a task return its ID and current revision, not its saved content, unless the agent also has `tasks:read`. Without read access, use the revision from the last successful receipt as `expected_updated_at` for edits, status changes, scheduling, moves, note appends and deletion. A stale revision is rejected even if the request would not change the task. A write-only create retry returns the original receipt only while the task is unchanged; it cannot fetch a newer revision. An append-note receipt echoes the submitted note, its creation time and `task_updated_at` for the next write.

With `tasks:read`, task rows in `get_task`, `list_tasks`, `get_today`, and `get_pending` include `project_id` and `ticket_id` (null if unset) and `links` (empty if none). `get_task` and `list_tasks` still return the original `extra`, including `extra.links` when stored. Use `list_projects` to find an ID in the task’s workspace. Pass it as `project_id` when creating a task, or use `update_task` with the current revision to assign it. On update, omit `project_id` to keep it or pass null to clear it.

Use optional `ticket_id` in `create_task` and `update_task` to set the existing **Task ID** field (free text, e.g. `EMP-3543`). Surrounding whitespace is trimmed. Omit it on update to keep it, or pass null to clear it (blank text also clears it).

Use `add_task_link` and `remove_task_link` with `tasks:write` and `expected_updated_at`. Add the ticket URL and each PR URL as separate reference links: call `add_task_link` once per URL and pass `updated_at` from each receipt as `expected_updated_at` for the next call. This preserves existing links and does not change `ticket_id`. New links must be absolute HTTP(S) URLs without credentials; they are trimmed before saving. To remove an existing link, copy its exact saved URL text, including for legacy links such as `mailto:`. Neither operation opens or fetches URLs. Adding an existing URL keeps its original label; removing a missing URL does nothing. Neither no-op costs quota. The receipt contains only task ID and `updated_at` (plus usage for a metered change). Stale changes return `task_changed`; a write-only grant needs a current revision even for a no-op. `link_task` only connects a task to an App record.

Meeting changes require `meetings:write`. Without `meetings:read`, the response contains only the meeting ID and current revision, and a stale revision is rejected even for a no-op.

`start_work` opens one span per agent connection on an owned task; reuse the supplied UUID to retry. `stop_work` closes it as a normal stopwatch entry, using measured seconds when supplied. Neither tool affects a human timer or changes the task’s status. Keep an open span alive with unmetered `heartbeat_work`: after four idle hours, 24 hours total, or connection revocation, Pomodoso closes it at the last heartbeat rather than recording unattended time. Device sync sees only the finished entry. Start and stop are metered only when they change state.

`get_today` and `get_pending` require `tasks:read`. The current snapshot can also show due habits (`habits:read`), meetings (`meetings:read`), focus entries (`time:read`) and today’s focus totals (`reports:summary:read`). These snapshot reads are unmetered; past focus totals use a report. Live timer status is only available with `time:read` and full device sync. `get_pending` includes due unfinished habits if granted.

`history` reads focus seconds and completed pomodoros per account-local day for an inclusive range of 1–31 dates (`reports:read`). `daily_report` and `weekly_report` add task completions, recurring occurrences resolved, logged meeting totals and focus by project and task (`reports:summary:read`). The weekly report uses the account’s configured week start. Reports can be limited to a workspace; each successful report counts toward the Free quota. To include an installed App’s matching report hook, pass its `app_id` and omit `workspace_id` (App data is account-wide). This also requires `apps:records:read` and does not add a separate charge. Hooks use their declared ranges anchored to the report date or week and evaluate against current saved data, not historical record revisions.

`list_apps`, `describe_app` and `list_records` are unmetered reads for enabled installations that have synced to the connected account. Approve `apps:read` for discovery and `apps:records:read` for saved records; pass the installed `app_id`, not the directory slug. `describe_app` returns advisory schemas and the installation's effective select options — each option has a `value` (immutable internal id) and a `label` (the name the user sees, which may have been renamed). Then pass a collection key to `list_records`, optionally with an exact `day` for daily collections. Records are paginated by ID (up to 20 per page; pass `next_after_id` as `after_id`). Each record from `list_records` includes a `labels` object alongside `data`: for every select field it maps the field key to its effective label string; for multiselect fields it maps to an array of labels. The `labels` key is omitted when the collection has no select/multiselect fields. Labels live outside `data` to avoid clashing with any manifest field that happens to share a name like `status_label`. These tools do not write or run apps.

App changes (`add_record`, `set_day`, `update_record`, `link_task`, `delete_record`) require `apps:write`; they run the shared manifest rules on the API server. Also grant `apps:records:read` to look up the latest revision before editing or deleting existing records, and always confirm cascade deletion. `app_values` evaluates selected computed keys and is metered, using `apps:records:read`. For select and multiselect fields, writes accept either the immutable `value` (preferred) or the user-visible label (case-insensitive, trimmed). If the supplied text is ambiguous — matching both a value and a different option's label, or matching several labels — the write is rejected with an error that lists all options as `value (label)`.

These grants are selected individually in the browser for both `connect` and remote OAuth. Check the current grant with `whoami`; a 403 `insufficient_scope` identifies the missing permission (`required_scope` in the API response). Ask the user whether to reconnect and grant it.

For local App writes/values, build `pnpm --filter @pomodoso/mcp build:app-engine` and set `AGENTS_APP_ENGINE_PATH` on the **Rust API** to the absolute `mcp/dist/app-engine.cjs` path. The API needs Node 22 on its PATH. This bundle is internal, not in the npm package or remote MCP image. The API fails closed when it is missing, crashes, times out, or returns an invalid/oversized result.

## Remote HTTP (development)

Build with `pnpm --filter @pomodoso/mcp build:remote`. Before running `node mcp/dist/remote.cjs`, set `POMODOSO_MCP_RESOURCE` to the canonical `/mcp` resource URL, `POMODOSO_OAUTH_ISSUER` to the Supabase OAuth issuer URL (including `/auth/v1`), and `POMODOSO_API_URL` to the Pomodoso API origin. The service defaults to listening on `127.0.0.1:8081` (`HOST` and `PORT` override the bind address). `/health` is a liveness probe, not an OAuth readiness check.

The Rust API must separately accept resource-bound OAuth credentials and have an active grant. Configure its audience to match `POMODOSO_MCP_RESOURCE` on the isolated API only. The HTTP service delegates verification to that API and does not accept stdio pairing credentials, issue OAuth tokens, or open a production listener by itself. See the [single-account Auth pilot runbook](ops/pilot.md) for a restricted test with managed Supabase.

## Local pairing smoke test

Install workspace dependencies and build the backend (`cd backend && SQLX_OFFLINE=true cargo build`). Create an empty, disposable local PostgreSQL database whose name begins with `pomodoso_mcp_e2e_`. From the repository root:

```sh
export POMODOSO_E2E_BACKEND="$PWD/backend/target/debug/pomodoso-backend"
export POMODOSO_E2E_DATABASE_URL=postgres://postgres@127.0.0.1:5432/pomodoso_mcp_e2e_pairing
# If Chrome is not in the default macOS location, set CHROME_PATH.
pnpm --filter @pomodoso/mcp e2e:pairing
```

The test starts the Rust backend on port 18780 and the web dev server on port 18781, then runs the actual approval page in Chrome and the bundled MCP CLI. It checks a work span and its tombstone across MCP stdio and the first-party sync API, then confirms the final drain. Device calls in this smoke test are wire fixtures, not a loaded extension or a native iOS client. The Supabase Auth service is a local fixture; no real OAuth provider or credentials are required. The test removes its temp profile but does not drop the database. Drop the test database when done.
