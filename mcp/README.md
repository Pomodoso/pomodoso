# Pomodoso MCP (development)

This private workspace package contains the MCP tool definitions and a stdio executable for local testing. It is not published. Both stdio pairing and the remote Supabase OAuth transport must be ready before release.

```sh
pnpm --filter @pomodoso/mcp test
pnpm --filter @pomodoso/mcp build
node mcp/dist/cli.cjs --help
```

To drive the executable from an MCP client, use `node` with the absolute path to `mcp/dist/cli.cjs`. Supply `POMODOSO_API_URL` (the staging backend origin or a local loopback origin) and `POMODOSO_AGENT_TOKEN` (a scoped token issued by that backend) via the client's secret environment configuration. Don't put tokens in command arguments, committed client configuration, or prompts. The test suite also runs the tool server against a fake backend without credentials.

The executable reserves stdout for MCP messages; diagnostics go to stderr. This package does not enable agents on any backend.
