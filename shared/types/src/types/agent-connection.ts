export interface AgentConnection {
  id: string;
  name: string;
  scopes: string[];
  created_at: string;
  last_used_at: string | null;
  transport: 'stdio' | 'oauth';
  provider_revocation_pending: boolean;
}

export function agentTransportLabel(transport: AgentConnection['transport']): string {
  return transport === 'oauth' ? 'Remote (OAuth)' : 'Local (stdio)';
}

export function agentLastUsed(connection: AgentConnection): string {
  return connection.last_used_at
    ? `Last used ${new Date(connection.last_used_at).toLocaleString()}`
    : 'No recorded use';
}
