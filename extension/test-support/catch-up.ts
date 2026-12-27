// Everything syncEngine.ts imports that catchUpSync's test stands in for: the
// account, the API, the database and the merge question.

export const world = {
  signedIn: true,
  settings: new Map<string, unknown>(),
  /** What /me answers. */
  features: { sync: false, agent_sync: false },
  /** Thrown by the sync cycle, when set. */
  failure: undefined as Error | undefined,
  /** Data here and no answer yet: the cycle asks instead of syncing. */
  questionPending: true,
};

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export class TokenApiClient {}
export const getMe = async () => ({ entitlements: { features: world.features } });
export const syncWithEpochRecovery = async (client: unknown, epoch: number, _reset: unknown, sync: (c: unknown, e: number) => Promise<void>) => {
  if (world.failure) throw world.failure;
  await sync(client, epoch);
};
export const admitAgentSync = async () => true;
export const hasReplaceableSyncContent = () => false;
export const pushEntities = async () => {};
export const pullEntities = async () => ({});
export const pullFinalEntities = pullEntities;
export const switchAgentSyncDevice = async () => {};
export const withSyncEpoch = (client: unknown) => client;

export const ensureFreshSession = async () => (world.signedIn ? { access_token: 't', user: { id: 'u' } } : null);
export const getExtensionSupabase = () => ({ auth: { getSession: async () => ({ data: { session: await ensureFreshSession() } }) } });

export const db = {
  settings: { get: async (key: string) => (world.settings.has(key) ? { value: world.settings.get(key) } : undefined) },
};
export const now = () => new Date().toISOString();
export const getDeviceId = async () => 'd';
export const setApplyingRemote = () => {};
export const normalizeWorkspaces = async () => false;
export const normalizeHabits = async () => false;
export const habitLogId = () => '';

export const readHabitTimer = async () => undefined;
export const rebaseHabitTimer = async () => {};
export const stopHabitTimer = async () => {};

export const CONTENT_TABLES: string[] = [];
export const getSyncChoice = async () => undefined;
export const hasLocalData = async () => world.questionPending;
export const needsSyncChoice = async () => world.questionPending;
export const getPendingSyncChoice = () => null;
export const clearPendingSyncChoice = () => {};
export const requestSyncChoice = () => {};
export const recordSyncChoice = async () => {};
export const replaceLocalData = async () => {};
