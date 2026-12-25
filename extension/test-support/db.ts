// `./db` for tests: the few Dexie calls the app, habit and clock code make, over
// maps. A transaction that throws puts every table back, as IndexedDB does.

type Row = Record<string, unknown>;

class Table {
  rows = new Map<string, Row>();
  /** Set by a test to make every write fail. */
  broken = false;
  private readonly keys: string[];
  constructor(...keys: string[]) {
    this.keys = keys;
  }
  private id(row: Row) {
    return JSON.stringify(this.keys.map((k) => row[k]));
  }
  private key(key: unknown) {
    return JSON.stringify(Array.isArray(key) ? key : [key]);
  }
  private write(row: Row) {
    if (this.broken) throw new Error('write failed');
    this.rows.set(this.id(row), structuredClone(row));
  }
  async get(key: unknown) {
    return structuredClone(this.rows.get(this.key(key)));
  }
  async bulkGet(keys: unknown[]) {
    return Promise.all(keys.map((k) => this.get(k)));
  }
  async put(row: Row) {
    this.write(row);
  }
  async add(row: Row) {
    this.write(row);
  }
  async bulkPut(rows: Row[]) {
    for (const row of rows) this.write(row);
  }
  async update(key: unknown, changes: Row) {
    const row = this.rows.get(this.key(key));
    if (row) this.write({ ...row, ...changes });
  }
  async toArray() {
    return structuredClone([...this.rows.values()]);
  }
  filter(keep: (row: never) => boolean) {
    const matching = () => [...this.rows.values()].filter(keep as (row: Row) => boolean);
    return {
      toArray: async () => structuredClone(matching()),
      modify: async (change: (row: never) => void) => {
        for (const row of matching()) (change as (row: Row) => void)(row);
      },
    };
  }
  where(field: string) {
    return { equals: (value: unknown) => this.filter((row: Row) => row[field] === value) };
  }
}

const tables = {
  plugins: new Table('id'),
  pluginRecords: new Table('id'),
  habits: new Table('id'),
  habitHistory: new Table('habitId', 'date'),
  achievements: new Table('id'),
  settings: new Table('key'),
};

async function transaction(_mode: string, ...args: unknown[]) {
  const run = args.at(-1) as () => Promise<unknown>;
  const before = Object.values(tables).map((t) => [t, structuredClone(t.rows)] as const);
  try {
    return await run();
  } catch (error) {
    for (const [table, rows] of before) table.rows = rows;
    throw error;
  }
}

export const db = { ...tables, transaction };
export const now = () => new Date().toISOString();
export const localDate = (timeZone: string) => new Date().toLocaleDateString('en-CA', { timeZone });
