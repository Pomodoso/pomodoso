# Pomodoso MCP

Connect an MCP client to the Pomodoso account you approve. Agents can manage tasks, log focus in increments, read focus history, and update habit progress within the permissions you grant. Free accounts get 20 metered uses per day across all connections, renewed at the account's local midnight; agents see how many are left and are told before they run out; Pro and Founder Lifetime are unlimited. Changes, reports and App computed values are metered. Ordinary reads, work heartbeats and successful no-op retries are not.

## Claude Code (recommended — MCP + skills in one step)

The Claude Code plugin installs the MCP server and both Pomodoso skills at once. Run inside Claude Code:

```text
/plugin install pomodoso --marketplace Pomodoso/pomodoso-mcp
```

Before Claude Code 2.1.275:

```text
/plugin marketplace add Pomodoso/pomodoso-mcp
/plugin install pomodoso@pomodoso
```

Then pair the plugin's stdio profile from your terminal:

```sh
npx -y @pomodoso/mcp connect --name "Claude Code" --profile claude-code
```

Open the printed URL and enter the verification code. The plugin uses stdio — if you already configured the remote server in Claude Code, use one of the two configurations, not both under the same name.

## Codex

Pair on the machine that runs Codex (Node.js 22+ required):

```sh
npx -y @pomodoso/mcp connect --name "Codex"
```

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.pomodoso]
command = "npx"
args    = ["-y", "@pomodoso/mcp"]
```

Install the Pomodoso skill so Codex knows how to use the tools:

```sh
npx skills add Pomodoso/pomodoso-mcp
```

## Cursor

Pair on the machine that runs Cursor:

```sh
npx -y @pomodoso/mcp connect --name "Cursor"
```

Add to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "pomodoso": { "command": "npx", "args": ["-y", "@pomodoso/mcp"] }
  }
}
```

Install the skill:

```sh
npx skills add Pomodoso/pomodoso-mcp
```

## Other MCP clients (stdio)

On Unix with Node.js 22 or newer, pair on the machine that runs your client:

```sh
npx -y @pomodoso/mcp connect --name "My MCP client"
```

Configure the client with `npx` as the executable and `-y @pomodoso/mcp` as its arguments. The approved credential is stored with owner-only permissions; don't put it in a repository or a prompt. To keep accounts separate, pass the same `--profile NAME` to `connect` and to the client.

If your client supports [skills.sh](https://skills.sh), install the skill:

```sh
npx skills add Pomodoso/pomodoso-mcp
```

Or copy the desired skill from this repo's [`skills/`](./skills/) directory, following your client's instructions.

## Remote HTTP

Point an OAuth-capable Streamable HTTP client at `https://mcp.pomodoso.com/mcp`. Sign in to Pomodoso in your browser and choose the permissions to grant. For example, in Claude Code:

```sh
claude mcp add --transport http pomodoso https://mcp.pomodoso.com/mcp
```

The remote connection does not support the Chrome timer bridge or offline profiles.

## Try it

- "Use Pomodoso to show my open priorities and suggest a plan. Don't change anything."
- "Find API-42, log the last nine minutes, and add this handoff note: retry logic is ready for review."
- "Show my weekly report. Include report lines from my reading App if I granted access."

## Manage access

In Pomodoso, open **Settings → Agents** to review scopes or revoke a connection. Approval turns on agent sync; on Free, one of your devices can sync alongside agents. Visit [the connection guide](https://pomodoso.com/mcp) for setup details.

This repository mirrors the install metadata and skills from the [Pomodoso monorepo](https://github.com/Pomodoso/pomodoso/tree/main/mcp). Changes belong in the monorepo.
