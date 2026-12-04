# Pomodoso MCP (development)

This private workspace package contains the MCP tool definitions and a stdio executable for local testing. It is not published. Browser approval and the remote Supabase OAuth transport must also be ready before release.

```sh
pnpm --filter @pomodoso/mcp test
pnpm --filter @pomodoso/mcp build
node mcp/dist/cli.cjs --help
```

To drive the executable from an MCP client, use `node` with the absolute path to `mcp/dist/cli.cjs`. Supply `POMODOSO_API_URL` (the staging backend origin or a local loopback origin) and `POMODOSO_AGENT_TOKEN` (a scoped token issued by that backend) via the client's secret environment configuration. Don't put tokens in command arguments, committed client configuration, or prompts. The test suite also runs the tool server against a fake backend without credentials.

Once browser approval is available on the test backend, run `node mcp/dist/cli.cjs connect --name "My MCP client"`. Open the printed Pomodoso approval URL and enter the verification code. On Unix the approved credential is stored at `~/.config/pomodoso/mcp-default.json` (0600), bound to that API origin. Use the same `--profile NAME` for setup and stdio to connect a different account. Profiles are never overwritten. On Windows, use the client’s secret environment configuration instead of file-based pairing.

The executable reserves stdout for MCP messages; diagnostics go to stderr. This package does not enable agents on any backend.

## Local pairing smoke test

Install workspace dependencies and build the backend (`cd backend && SQLX_OFFLINE=true cargo build`). Create an empty, disposable local PostgreSQL database whose name begins with `pomodoso_mcp_e2e_`. From the repository root:

```sh
export POMODOSO_E2E_BACKEND="$PWD/backend/target/debug/pomodoso-backend"
export POMODOSO_E2E_DATABASE_URL=postgres://postgres@127.0.0.1:5432/pomodoso_mcp_e2e_pairing
# If Chrome is not in the default macOS location, set CHROME_PATH.
pnpm --filter @pomodoso/mcp e2e:pairing
```

The test starts the Rust backend on port 18780 and the web dev server on port 18781, then runs the actual approval page in Chrome and the bundled MCP CLI. The Supabase Auth service is a local fixture; no real OAuth provider or credentials are required. The test removes its temp profile but does not drop the database. Drop the test database when done.
