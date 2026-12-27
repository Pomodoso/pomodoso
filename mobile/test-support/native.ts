// What the tests don't exercise: sync, notifications, sounds and React.
import { randomUUID } from 'node:crypto';

export { randomUUID };
export const triggerSync = () => {};
export const markTaskOrderDirty = () => {};
export const cancelScheduledNotification = async () => true;
export const scheduleSessionEndNotification = async () => null;
export const playSound = () => {};
export const wireKeyFor = () => null;
export const addDatabaseChangeListener = () => ({ remove() {} });
export const useSettings = () => ({ settings: {} });
export const useCallback = <T>(f: T) => f;
export const useMemo = <T>(f: () => T) => f();
export const useEffect = () => {};
export const useState = <T>(v: T | (() => T)) => [typeof v === 'function' ? (v as () => T)() : v, () => {}] as const;
export const AppState = { addEventListener: () => ({ remove() {} }) };
export const Alert = { alert: (title: string, message?: string) => { throw new Error(`${title}: ${message ?? ''}`); } };
export class File {}
export const Paths = {};
export const isAvailableAsync = async () => false;
export const shareAsync = async () => {};

// The account and sync pluginCatchUp.ts talks to, set by its test.
export const server: {
  userId: string;
  syncs: number;
  sync: () => Promise<string>;
  onMe: (() => void) | undefined;
  asked: number;
  features: { sync: boolean; agent_sync: boolean };
} = { userId: 'a', syncs: 0, sync: async () => 'synced', onMe: undefined, asked: 0, features: { sync: false, agent_sync: false } };
export const syncNow = () => {
  server.syncs++;
  return server.sync();
};
export const API_URL = 'http://api.test';
export const isAuthConfigured = () => true;
export const getMobileSupabase = () => ({
  auth: { getSession: async () => ({ data: { session: { access_token: 't', user: { id: server.userId } } } }) },
});
// Of @pomodoso/api, which node's type stripping can't load.
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export class TokenApiClient {}
export const getMe = async () => {
  server.asked++;
  server.onMe?.();
  return { entitlements: { features: server.features } };
};
