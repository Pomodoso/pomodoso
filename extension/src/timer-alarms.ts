const names = ['pomo-end', 'pomo-countdown', 'break-end', 'break-countdown', 'break-prompt-end', 'pomo-autostart'] as const;
export type TimerAlarmName = typeof names[number];
const isTimerAlarm = (value: string): value is TimerAlarmName => (names as readonly string[]).includes(value);
const prefix = 'pomodoso-timer/';
const key = 'pomodosoTimerAlarms';
type AlarmNames = Partial<Record<TimerAlarmName, string | null>>;

interface TimerAlarmStorage {
  read: () => Promise<AlarmNames>;
  write: (mapping: AlarmNames) => Promise<void>;
  clear: (fullName: string) => Promise<unknown>;
  create: (fullName: string, minutes: number) => Promise<void>;
}

/** Call only under the worker's timer queue. A registered one-shot alarm name
 * has exactly one generation. The browser may already have delivered an event
 * at clear() time, so validate it at execution time, not just at delivery. */
export function createTimerAlarms(storage: TimerAlarmStorage) {
  async function clear(...kinds: TimerAlarmName[]) {
    const mapping = await storage.read();
    const old = kinds.map(kind => mapping[kind] ?? kind);
    for (const kind of kinds) mapping[kind] = null;
    await storage.write(mapping);
    await Promise.all(old.map(name => storage.clear(name)));
  }
  return {
    clear,
    clearAll: () => clear(...names),
    async schedule(kind: TimerAlarmName, minutes: number) {
      await clear(kind);
      const mapping = await storage.read();
      const name = `${prefix}${kind}/${crypto.randomUUID()}`;
      await storage.write({ ...mapping, [kind]: name });
      await storage.create(name, minutes);
    },
    async claim(name: string): Promise<TimerAlarmName | null> {
      const kind = name.startsWith(prefix) ? name.slice(prefix.length).split('/')[0] ?? '' : name;
      if (!isTimerAlarm(kind)) return null;
      const mapping = await storage.read();
      // A scheduled legacy alarm survives extension update, unless this
      // worker has already cleared or rescheduled that logical alarm.
      if (name !== (mapping[kind] === undefined ? kind : mapping[kind])) return null;
      await storage.write({ ...mapping, [kind]: null });
      return kind;
    },
  };
}

export const chromeTimerAlarms = () => createTimerAlarms({
  read: async () => ((await chrome.storage.local.get(key))[key] as AlarmNames | undefined) ?? {},
  write: async mapping => chrome.storage.local.set({ [key]: mapping }),
  clear: async name => chrome.alarms.clear(name),
  create: async (name, minutes) => chrome.alarms.create(name, { delayInMinutes: minutes }),
});
