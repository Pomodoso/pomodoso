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
