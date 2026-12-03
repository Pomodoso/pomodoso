import type { ISOTimestamp, UUID } from '@pomodoso/types';
import type { IApiClient } from './client.ts';
import { ApiError } from './error.ts';

export interface SyncEntity {
  table: string;
  id: UUID;
  data: Record<string, unknown>;
  updated_at: ISOTimestamp;
  deleted_at: ISOTimestamp | null;
}

export interface PushBody {
  // Legacy fallback — sync is user-global; entities carry their own workspace_id.
  workspace_id?: UUID;
  entities: SyncEntity[];
}

export interface PushResponse {
  accepted: number;
}

export interface PullResponse {
  entities: SyncEntity[];
  server_time: ISOTimestamp;
  drain_receipt?: UUID;
}

/** A replacement needs usable data, not just cursor metadata, tombstones, a
 *  settings beacon, or an empty default workspace. Be conservative about
 *  content older clients might ignore. Never replace from a final drain. */
export function hasReplaceableSyncContent(snapshot: PullResponse): boolean {
  if (snapshot.drain_receipt || !Number.isFinite(Date.parse(snapshot.server_time)) || !Array.isArray(snapshot.entities)) return false;
  const live = snapshot.entities.filter(row => row?.deleted_at === null && row.data);
  const workspaces = new Set(live.filter(row => row.table === 'workspace').map(row => row.id));
  if (workspaces.size === 0) return false;
  return live.some(row => {
    if (row.table === 'habit') return typeof row.data.name === 'string';
    if (!workspaces.has(String(row.data.workspace_id ?? ''))) return false;
    if (row.table === 'project') return typeof row.data.name === 'string';
    return (row.table === 'task' || row.table === 'meeting') && typeof row.data.title === 'string';
  });
}

export interface AgentSyncState {
  phase: 'active' | 'draining' | 'off';
  device_id: UUID | null;
  sync_epoch: number;
}

export function getAgentSyncState(client: IApiClient): Promise<AgentSyncState> {
  return client.get<AgentSyncState>('/agents/sync');
}

export function switchAgentSyncDevice(client: IApiClient, deviceId: UUID): Promise<void> {
  return client.post<void>('/agents/sync/device', { device_id: deviceId });
}

export function acknowledgeAgentDrain(client: IApiClient, deviceId: UUID, receipt: UUID): Promise<void> {
  return client.post<void>('/agents/sync/drain', { device_id: deviceId, receipt });
}

/** Returns true only if a normal push+pull cycle is allowed. A final pull is
 *  deliberately a separate path and its receipt never escapes before storage. */
export async function admitAgentSync(
  client: IApiClient,
  deviceId: UUID,
  persistFinalPull: () => Promise<PullResponse>,
): Promise<boolean> {
  const state = await getAgentSyncState(client);
  if (state.phase === 'off') return false;
  if (state.device_id && state.device_id !== deviceId) {
    throw new ApiError(403, state.phase === 'draining' ? 'agent_sync_draining' : 'device_limit');
  }
  if (state.phase === 'active') return true;
  if (state.phase !== 'draining') return false;
  const response = await persistFinalPull();
  if (response.drain_receipt) await acknowledgeAgentDrain(client, deviceId, response.drain_receipt);
  return false;
}

export async function pushEntities(
  client: IApiClient,
  body: PushBody,
  deviceId?: UUID,
): Promise<PushResponse> {
  if (!deviceId) return client.post<PushResponse>('/sync/push', body);
  return client.fetch<PushResponse>('/sync/push', {
    method: 'POST', headers: { 'x-pomodoso-device': deviceId }, body: JSON.stringify(body),
  });
}

export async function pullEntities(
  client: IApiClient,
  since?: ISOTimestamp,
  deviceId?: UUID,
): Promise<PullResponse> {
  const params = new URLSearchParams();
  if (since) params.set('since', since);
  const qs = params.toString();
  const path = `/sync/pull${qs ? `?${qs}` : ''}`;
  return deviceId
    ? client.fetch<PullResponse>(path, { method: 'GET', headers: { 'x-pomodoso-device': deviceId } })
    : client.get<PullResponse>(path);
}
