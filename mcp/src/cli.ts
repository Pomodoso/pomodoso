import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { createAgentApi } from './agent-api.ts';
import { createPomodosoServer } from './tools.ts';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write('Pomodoso MCP development server (stdio). Set POMODOSO_AGENT_TOKEN and optionally POMODOSO_API_URL.\n');
    return;
  }
  if (args.length) {
    process.stderr.write('Unknown option. Run with --help.\n');
    process.exitCode = 2;
    return;
  }
  const token = process.env.POMODOSO_AGENT_TOKEN;
  if (!token || !/^pmd_[a-fA-F0-9]{64}$/.test(token)) {
    process.stderr.write('Set POMODOSO_AGENT_TOKEN to an agent token for the development backend.\n');
    process.exitCode = 2;
    return;
  }
  const api = createAgentApi(process.env.POMODOSO_API_URL ?? 'https://api.pomodoso.com', token);
  await createPomodosoServer(api).connect(new StdioServerTransport());
}

// stdout belongs to MCP messages. Don't log exceptions or secrets.
void main().catch(() => {
  process.stderr.write('Could not start the Pomodoso MCP server. Check the API URL and transport.\n');
  process.exitCode = 1;
});
