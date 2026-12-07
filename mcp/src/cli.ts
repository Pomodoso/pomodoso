import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { agentTokenPattern, createAgentApi, parseApiOrigin } from './agent-api.ts';
import { connect, savedToken } from './connection.ts';
import { createPomodosoServer } from './tools.ts';
import { installNativeTimerHost, NativeTimerInstallError, removeNativeTimerHost } from './native-timer-install.ts';
import { registerLocalTimerControl, registerLocalTimerStatus } from './native-timer-status.ts';

const help = `Pomodoso MCP development server (stdio)
  pomodoso-mcp [--profile <profile>] [--local-timer-status] [--local-timer-control]
  pomodoso-mcp connect [--name <display name>] [--profile <profile>]
  pomodoso-mcp install-timer-host  (Chrome on macOS/Linux; does not enable control)
  pomodoso-mcp remove-timer-host

Set POMODOSO_API_URL for a local or staging backend. A POMODOSO_AGENT_TOKEN supplied by your client overrides a saved profile.
`;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === 'install-timer-host' || args[0] === 'remove-timer-host') {
    if (args.length === 2 && args[1] === '--help') { process.stdout.write(help); return; }
    if (args.length !== 1) throw new Error('unexpected timer host arguments');
    const installing = args[0] === 'install-timer-host';
    try {
      if (installing) await installNativeTimerHost(join(__dirname, 'native-timer-host.cjs'));
      else await removeNativeTimerHost();
      process.stdout.write(installing ? 'Pomodoso timer host installed. This does not enable timer control in Chrome.\n' : 'Pomodoso timer host removed.\n');
    } catch (error) {
      process.stderr.write(error instanceof NativeTimerInstallError ? `${error.message}\n`
        : 'Could not update the Chrome timer host. Close Chrome and check the installation directories before retrying.\n');
      process.exitCode = 1;
    }
    return;
  }
  const pairing = args[0] === 'connect';
  const { values } = parseArgs({ args: pairing ? args.slice(1) : args, options: {
    help: { type: 'boolean' }, profile: { type: 'string' }, name: { type: 'string' }, 'local-timer-status': { type: 'boolean' },
    'local-timer-control': { type: 'boolean' },
  } });
  if (pairing ? values['local-timer-status'] !== undefined || values['local-timer-control'] !== undefined : values.name !== undefined) throw new Error('incompatible arguments');
  if (values.help) { process.stdout.write(help); return; }
  const base = parseApiOrigin(process.env.POMODOSO_API_URL ?? 'https://api.pomodoso.com');
  const profile = values.profile ?? 'default';
  if (pairing) {
    const interrupted = new AbortController();
    const abort = () => interrupted.abort();
    process.once('SIGINT', abort);
    process.once('SIGTERM', abort);
    try {
      await connect({ baseUrl: base.origin, name: typeof values.name === 'string' ? values.name : 'Pomodoso MCP',
        profile, signal: interrupted.signal, showCode: (url, code) => {
          process.stderr.write(`Open ${url} and enter verification code ${code}. Waiting for approval…\n`);
        },
      });
      process.stderr.write('Pomodoso is connected. Start your MCP client with the same profile and API URL.\n');
    } catch {
      process.stderr.write('Could not complete pairing. Check your API URL, config directory and profile, then try again.\n');
      process.exitCode = 1;
    } finally {
      process.off('SIGINT', abort);
      process.off('SIGTERM', abort);
    }
    return;
  }
  const token = process.env.POMODOSO_AGENT_TOKEN ?? await savedToken(base, profile);
  if (!token || !agentTokenPattern.test(token)) {
    process.stderr.write('Run pomodoso-mcp connect, or set POMODOSO_AGENT_TOKEN for the development backend.\n');
    process.exitCode = 2;
    return;
  }
  const server = createPomodosoServer(createAgentApi(base.origin, token));
  // Control implies status: every change needs the session from a read.
  if (values['local-timer-status'] || values['local-timer-control']) registerLocalTimerStatus(server);
  if (values['local-timer-control']) registerLocalTimerControl(server);
  await server.connect(new StdioServerTransport());
}

// stdout belongs to MCP messages. Don't log exceptions or secrets.
void main().catch(() => {
  process.stderr.write('Could not start Pomodoso MCP. Check arguments (--help), API URL and credentials.\n');
  process.exitCode = 1;
});
