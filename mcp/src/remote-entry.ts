import { createRemoteServer } from './remote.ts';

function start() {
  const { POMODOSO_MCP_RESOURCE: resource, POMODOSO_OAUTH_ISSUER: authorizationServer, POMODOSO_API_URL: apiOrigin,
    PORT = '8081', HOST = '127.0.0.1' } = process.env;
  if (!resource || !authorizationServer || !apiOrigin) throw new Error('Remote MCP requires resource, issuer and API URLs.');
  const port = Number(PORT);
  if (!/^\d+$/.test(PORT) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port.');
  const server = createRemoteServer({ resource, authorizationServer, apiOrigin });
  server.on('error', () => {
    process.stderr.write('Could not listen for MCP HTTP requests.\n');
    process.exitCode = 1;
  });
  server.listen(port, HOST, () => process.stderr.write('Pomodoso MCP HTTP listening.\n'));
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => server.close());
}

try { start(); }
catch {
  process.stderr.write('Configure POMODOSO_MCP_RESOURCE, POMODOSO_OAUTH_ISSUER and POMODOSO_API_URL before starting HTTP.\n');
  process.exitCode = 1;
}
