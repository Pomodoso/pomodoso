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
