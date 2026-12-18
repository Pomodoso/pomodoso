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

Then pair the plugin's stdio profile from your terminal (Unix, Node.js 22+):

```sh
npx -y @pomodoso/mcp connect --name "Claude Code" --profile claude-code
```

Open the printed URL, enter the verification code, approve the permissions, and restart Claude Code so it loads the tools. The plugin uses stdio — if you already configured the remote server in Claude Code, use one of the two configurations, not both under the same name.

If the connection is revoked, remove the local credential file first (`~/.config/pomodoso/mcp-claude-code.json`), then run `connect` again with `--profile claude-code` and restart Claude Code.

## Codex

Pair on the machine that runs Codex (Unix, Node.js 22+):

```sh
npx -y @pomodoso/mcp connect --name "Codex"
```

Open the printed URL, enter the verification code and approve the permissions. This saves a credential as the `default` profile. To run multiple agents on the same machine, pass the same `--profile NAME` to both `connect` and the `args` array in your config.

If the connection is revoked, remove only the credential file for the revoked profile (`~/.config/pomodoso/mcp-default.json` if no `--profile` was passed, or `mcp-NAME.json` for a named profile), then run `connect` again with the same `--profile` and restart Codex.

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.pomodoso]
command = "npx"
args    = ["-y", "@pomodoso/mcp"]
```

Install the Pomodoso skill so Codex knows when and how to use the tools:

```sh
npx skills add Pomodoso/pomodoso-mcp
```

## Cursor

Pair on the machine that runs Cursor (Unix, Node.js 22+):

```sh
npx -y @pomodoso/mcp connect --name "Cursor"
```

Open the printed URL, enter the verification code and approve the permissions. This saves a credential as the `default` profile. To run multiple agents on the same machine, pass the same `--profile NAME` to both `connect` and the `args` array in your config.

If the connection is revoked, remove only the credential file for the revoked profile (`~/.config/pomodoso/mcp-default.json` if no `--profile` was passed, or `mcp-NAME.json` for a named profile), then run `connect` again with the same `--profile` and restart Cursor.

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

Open the printed URL, enter the verification code and approve the permissions. This saves a credential as the `default` profile. To run multiple agents on the same machine, pass the same `--profile NAME` to both `connect` and your client's configuration. The approved credential is stored with owner-only permissions; don't put it in a repository or a prompt.

If the connection is revoked, remove only the credential file for the revoked profile (`~/.config/pomodoso/mcp-default.json` if no `--profile` was passed, or `mcp-NAME.json` for a named profile), then run `connect` again with the same `--profile` and restart the agent.

Configure the client with `npx` as the executable and `-y @pomodoso/mcp` as its arguments.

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

Then open the `/mcp` command in Claude Code, select `pomodoso`, and complete the OAuth sign-in in your browser to approve the permissions.

Install the Pomodoso skill so your agent knows when and how to use the tools:

```sh
npx skills add Pomodoso/pomodoso-mcp
```

Or import the desired skill from this repo's [`skills/`](./skills/) directory following your client's instructions.

The remote connection does not support the Chrome timer bridge or local stdio profiles.

## Try it

- "Use Pomodoso to show my open priorities and suggest a plan. Don't change anything."
- "Find API-42, log the last nine minutes, and add this handoff note: retry logic is ready for review."
- "Show my weekly report. Include report lines from my reading App if I granted access."

## Manage access

In Pomodoso, open **Settings → Agents** to review scopes or revoke a connection. Approval turns on agent sync; on Free, one of your devices can sync alongside agents. Visit [the connection guide](https://pomodoso.com/mcp) for setup details.

For installed Apps, whether you connect locally or over OAuth, choose the permissions you want to grant:

- **View installed Apps and their collection schemas** (`apps:read`) to find an App and see what its collections accept. For select fields, the response includes each option's `value` (immutable internal id) and `label` (the name shown to the user, which may differ if the user renamed it).
- **Read saved App records** (`apps:records:read`) to see records (such as Kanban cards) and get their latest revision before editing or deleting them. Each record includes a `labels` object alongside `data`: for every select field it maps the field key to its effective label; for multiselect fields it maps to an array of labels. Labels live outside `data` so they can never clash with a manifest field named e.g. `status_label`.
- **Create, edit and delete App records** (`apps:write`) to make changes. This does not grant read access; choose it separately if needed. For select and multiselect fields, a trimmed exact value wins. Otherwise the label must match one option after trimming and ignoring case; errors list the valid options.

If a tool reports a missing permission, check the current grant in **Settings → Agents** or ask the agent to call `whoami`. To add a permission to an existing connection, revoke it in **Settings → Agents** and reconnect:

- **stdio:** delete the profile file (`~/.config/pomodoso/mcp-<profile>.json`, e.g. `mcp-claude-code.json`) and run `connect` again with the same `--profile`, then approve the updated permissions.
- **OAuth (remote):** revoking in Settings is enough — reopen the OAuth authorization flow and approve the updated permissions.

This repository mirrors the install metadata and skills from the [Pomodoso monorepo](https://github.com/Pomodoso/pomodoso/tree/main/mcp). Changes belong in the monorepo.
