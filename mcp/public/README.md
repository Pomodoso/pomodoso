# Pomodoso MCP

Connect an MCP client to the Pomodoso account you approve. Agents can manage tasks, log focus in increments, read focus history, and update habit progress within the permissions you grant. Free accounts get 10 metered uses per day across all connections; Pro and Founder Lifetime are unlimited. Ordinary reads and successful idempotent retries are not metered.

## Remote HTTP

Point an OAuth-capable Streamable HTTP client at `https://mcp.pomodoso.com/mcp`. Sign in to Pomodoso in your browser and choose the permissions to grant. For example, in Claude Code:

```sh
claude mcp add --transport http pomodoso https://mcp.pomodoso.com/mcp
```

## Local stdio

On Unix with Node.js 22 or newer, run:

```sh
npx -y @pomodoso/mcp connect --name "My MCP client"
```

Open the printed URL and enter the verification code. Configure the client with `npx` as the executable and `-y @pomodoso/mcp` as its arguments. The approved credential is stored with owner-only permissions; don't put it in a repository or a prompt. To keep accounts separate, pass the same `--profile NAME` to `connect` and to the client.

For the Claude Code plugin, install `pomodoso` from the `Pomodoso/pomodoso-mcp` marketplace:

```text
/plugin install pomodoso --marketplace Pomodoso/pomodoso-mcp
```

Then pair using its `claude-code` profile:

```sh
npx -y @pomodoso/mcp connect --name "Claude Code" --profile claude-code
```

The marketplace plugin uses stdio. If you already configured the remote server in Claude Code, use one of the two configurations, not both under the same name.

## Manage access

In Pomodoso, open **Settings → Agents** to review scopes or revoke a connection. Approval turns on agent sync; on Free, one of your devices can sync alongside agents. Visit [the connection guide](https://pomodoso.com/mcp) for setup details.

This repository mirrors the install metadata and skills from the [Pomodoso monorepo](https://github.com/Pomodoso/pomodoso/tree/main/mcp). Changes belong in the monorepo.
