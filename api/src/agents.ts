import { parseAgentUsage, type AgentConnection, type AgentUsage } from '@pomodoso/types';
import type { IApiClient } from './client.ts';

export function listAgentConnections(client: IApiClient, signal: AbortSignal): Promise<AgentConnection[]> {
  return client.fetch('/agents?include_pending_revocations=true', { method: 'GET', cache: 'no-store', signal });
}

export async function revokeAgentConnection(client: IApiClient, id: string): Promise<'revoked' | 'provider-pending'> {
  const result = await client.fetch<{ provider_revocation_pending: true } | undefined>(
    `/agents/${encodeURIComponent(id)}`, { method: 'DELETE', cache: 'no-store' },
  );
  return result?.provider_revocation_pending === true ? 'provider-pending' : 'revoked';
}

/** Today's agent changes for the signed-in account; rejects a malformed reply. */
export async function getAgentUsage(client: IApiClient, signal: AbortSignal): Promise<AgentUsage> {
  const usage = parseAgentUsage(await client.fetch('/agents/usage', { method: 'GET', cache: 'no-store', signal }));
  if (!usage) throw new Error('Unexpected agent usage response.');
  return usage;
}
