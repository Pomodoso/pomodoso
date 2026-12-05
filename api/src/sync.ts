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

export function acknowledgeAgentDrain(client: IApiClient, deviceId: UUID, receipt: UUID, recoveryEpoch: number): Promise<void> {
  return client.post<void>('/agents/sync/drain', { device_id: deviceId, receipt, recovery_epoch: recoveryEpoch });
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
  if (response.drain_receipt) await acknowledgeAgentDrain(client, deviceId, response.drain_receipt, state.sync_epoch);
  return false;
}

export function withSyncEpoch(client: IApiClient, epoch: number): IApiClient {
  if (epoch === 0) return client;
  const syncPath = (path: string) => path === '/sync/push' || path === '/sync/pull' || path.startsWith('/sync/pull?');
  function fetch<T>(path: string, init?: RequestInit): Promise<T> {
    if (!syncPath(path)) return client.fetch<T>(path, init);
    // The existing clients use plain header records; preserve the device
    // header supplied by limited push/pull.
    return client.fetch<T>(path, {
      ...init, headers: { ...(init?.headers as Record<string, string> | undefined), 'x-pomodoso-sync-epoch': String(epoch) },
    });
  }
  return {
    fetch,
    get<T>(path: string) { return syncPath(path) ? fetch<T>(path, { method: 'GET' }) : client.get<T>(path); },
    post<T>(path: string, body: unknown) {
      return syncPath(path) ? fetch<T>(path, { method: 'POST', body: JSON.stringify(body) }) : client.post<T>(path, body);
    },
  };
}

/** A retired mirror must never accept an old cursor or old dirty-set. Clear
 *  local sync metadata before retrying once, never on a generic HTTP error. */
export async function syncWithEpochRecovery(
  client: IApiClient,
  epoch: number,
  resetLocalSyncMetadata: (epoch: number) => Promise<void>,
  sync: (client: IApiClient, epoch: number) => Promise<void>,
): Promise<void> {
  try {
    await sync(withSyncEpoch(client, epoch), epoch);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 409 || error.message !== 'sync_epoch_mismatch') throw error;
    const { sync_epoch: current } = await client.get<{ sync_epoch: number }>('/sync/epoch');
    if (!Number.isInteger(current) || current <= epoch || current > 0x7fff_ffff) throw error;
    await resetLocalSyncMetadata(current);
    await sync(withSyncEpoch(client, current), current);
  }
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
  timeTombstones = false,
  signal?: AbortSignal,
): Promise<PullResponse> {
  const params = new URLSearchParams();
  if (since) params.set('since', since);
  if (timeTombstones) params.set('time_tombstones', 'true');
  const qs = params.toString();
  const path = `/sync/pull${qs ? `?${qs}` : ''}`;
  if (!deviceId && !signal) return client.get<PullResponse>(path);
  return client.fetch<PullResponse>(path, {
    method: 'GET', ...(deviceId ? { headers: { 'x-pomodoso-device': deviceId } } : {}),
    ...(signal ? { signal } : {}),
  });
}

/** A final pull always takes a full snapshot. Bound the network and JSON
 * decode before handing it to storage: some runtimes leave a partial-body
 * read pending after the connection drops. Late results cannot be applied. */
export async function pullFinalEntities(
  client: IApiClient, deviceId: UUID, timeoutMs = 60_000,
): Promise<PullResponse> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('The final sync download timed out. Try again.'));
        controller.abort();
      }, timeoutMs);
    });
    return await Promise.race([pullEntities(client, undefined, deviceId, true, controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
