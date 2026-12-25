// `@/db/client` over an in-memory node:sqlite, with the app's own CREATE TABLEs
// and drizzle's expo driver, so queries, transactions and savepoints are real.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/expo-sqlite';

import * as schema from '../db/schema.ts';

const raw = new DatabaseSync(':memory:');
const source = readFileSync(new URL('../db/client.ts', import.meta.url), 'utf8');
for (const create of source.matchAll(/CREATE TABLE IF NOT EXISTS \w+ \([\s\S]*?\);/g)) raw.exec(create[0]);
for (const column of source.matchAll(/ALTER TABLE \w+ ADD COLUMN [^;']+;/g)) {
  try {
    raw.exec(column[0]);
  } catch {
    // Already in its CREATE TABLE.
  }
}

const client = {
  execSync: (sql: string) => raw.exec(sql),
  prepareSync(sql: string) {
    const rows = (params: unknown[], arrays: boolean) => {
      const statement = raw.prepare(sql);
      statement.setReturnArrays(arrays);
      return statement.all(...(params as never[]));
    };
    const read = /^\s*select/i.test(sql);
    return {
      executeSync(params: unknown[]) {
        const info = read ? undefined : raw.prepare(sql).run(...(params as never[]));
        return {
          changes: Number(info?.changes ?? 0),
          lastInsertRowId: Number(info?.lastInsertRowid ?? 0),
          getAllSync: () => (read ? rows(params, false) : []),
          getFirstSync: () => (read ? rows(params, false)[0] : null),
        };
      },
      executeForRawResultSync: (params: unknown[]) => ({ getAllSync: () => rows(params, true) }),
    };
  },
};

export const db = Object.assign(drizzle(client as never, { schema }), { $client: client });
