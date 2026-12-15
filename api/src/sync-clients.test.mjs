// Run the actual client sync engines, including their storage transactions.
// Only the platform APIs, login and HTTP boundary are stand-ins.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { build } from 'esbuild';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';

const mocks = `
  export const API_URL = 'https://sync.invalid';
  export const getMobileSupabase = () => ({ auth: { getSession: async () => ({
    data: { session: { user: { id: 'alice' }, access_token: 'token' } }
  }) } });
  export const getExtensionSupabase = getMobileSupabase, ensureFreshSession = () => null;
  export const openDatabaseSync = () => globalThis.sqlite, randomUUID = () => crypto.randomUUID();
  const noop = () => null;
  export { noop as addDatabaseChangeListener, noop as readHabitTimer, noop as dropHabitTimer,
    noop as stopHabitTimer, noop as rebaseHabitTimer, noop as runningHabitClockId,
    noop as forgetHabitClock, noop as stopHabitClock, noop as rebaseHabitClock,
    noop as cancelScheduledNotification };
`;

// Expo's synchronous result shape for Drizzle, backed by in-memory SQLite.
function expo(sql) {
  return {
    execSync: q => sql.exec(q),
    getFirstSync: (q, args = []) => sql.prepare(q).get(...args),
    getAllSync: (q, args = []) => sql.prepare(q).all(...args),
    runSync: (q, args = []) => sql.prepare(q).run(...args),
    prepareSync(q) {
      const stmt = sql.prepare(q);
      function execute(args, raw = false) {
        stmt.setReturnArrays(raw);
        if (!stmt.columns().length) return stmt.run(...args);
        return { getAllSync: () => stmt.all(...args), getFirstSync: () => stmt.get(...args) };
      }
      return { executeSync: execute, executeForRawResultSync: args => execute(args, true) };
    },
  };
}

async function bundle(mobile) {
  const dir = `${import.meta.dirname}/../../${mobile ? 'mobile' : 'extension'}`;
  const files = mobile ? ['utils/sync', 'utils/syncChoice', 'db/client'] : ['src/syncEngine', 'src/syncChoice', 'src/db'];
  const result = await build({
    stdin: { resolveDir: dir, contents: files.map(f => `export * from './${f}';`).join('\n') },
    tsconfig: `${dir}/tsconfig.json`, bundle: true, platform: 'node', write: false,
    define: { 'import.meta.env': '{}' },
    plugins: [{ name: 'platform', setup(b) {
      const filter = /^(\.\/(supabaseClient|habitTimer)|expo-(crypto|sqlite)|@\/(lib\/supabase|hooks\/useHabitTimer|notifications))$/;
      b.onResolve({ filter }, () => ({ path: 'platform', namespace: 'stub' }));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: mocks }));
    } }],
  });
  const load = new Function('module', 'require', result.outputFiles[0].text);
  return () => {
    const module = { exports: {} };
    load(module, createRequire(import.meta.url));
    return module.exports;
  };
}

for (const mobile of [false, true]) {
  const load = await bundle(mobile);
  for (const choice of ['cloud', 'merge', 'empty']) {
    test(`${mobile ? 'mobile' : 'extension'}: bootstrap races first sync, ${choice}, restart`, async t => {
      const sql = new DatabaseSync(':memory:');
      t.after(() => sql.close());
      Object.assign(globalThis, { sqlite: expo(sql), indexedDB: new IDBFactory(), IDBKeyRange,
        chrome: { runtime: { sendMessage: async () => ({ ok: true }) } } });
      const ts = new Date().toISOString();
      const remote = crypto.randomUUID();
      const entities = [
        { table: 'workspace', id: remote, data: { name: 'Work' } },
        { table: 'task', id: crypto.randomUUID(), data: { title: 'Remote', workspace_id: remote } },
      ].map(row => ({ ...row, updated_at: ts, deleted_at: null }));
      const pushed = [];
      let failPull = false;
      t.mock.method(globalThis, 'fetch', async (url, init) => {
        if (failPull && url.includes('/sync/pull')) throw new Error('interrupted');
        if (url.endsWith('/sync/push')) pushed.push(...JSON.parse(init.body).entities.filter(e => e.table === 'workspace'));
        return Response.json({ server_time: ts, entities: choice === 'empty' ? [] : entities });
      });
      const args = ['token', 'https://sync.invalid', 'alice', 'full'];
      let client = load();
      if (!mobile) t.after(() => client.db.delete());
      const sync = () => mobile ? client.syncNow() : client.syncAll(...args);
      const ids = () => mobile ? sql.prepare('SELECT id FROM workspace').all().map(w => w.id) : client.db.workspaces.toCollection().primaryKeys();
      let local;
      if (mobile) {
        client.recordSyncEntitlement('full');
        [local] = await ids();
        // Adopt the seeded workspace at the first await after checking for user data.
        const prepare = sqlite.prepareSync;
        sqlite.prepareSync = q => {
          if (q.includes('from "pomodoro_session" limit')) {
            sqlite.prepareSync = prepare;
            queueMicrotask(() => sql.exec("UPDATE workspace SET name = 'Local', created_at = '2020-01-01T00:00:00Z'"));
          }
          return prepare(q);
        };
      } else {
        client.initSync(...args, () => {});
        local = crypto.randomUUID();
        // Finish the popup's UUID seed just after the worker counted workspaces.
        const table = Object.getPrototypeOf(client.db.tasks);
        const count = table.count;
        table.count = async function (...args) {
          const n = await count.apply(this, args);
          if (this.name === 'workspaces') {
            table.count = count;
            await client.db.workspaces.put({ id: local, name: 'Personal', updatedAt: ts });
          }
          return n;
        };
      }
      await sync();
      const pending = client.getPendingSyncChoice();
      assert.equal(pending?.canReplace, choice !== 'empty');
      if (choice === 'cloud') {
        failPull = true;
        await assert.rejects(client.resolveSyncChoiceAndSync(pending.scope, choice), /interrupted/);
        failPull = false;
      }
      await sync(); // another automatic trigger while unanswered
      assert.deepEqual(pushed, []);
      assert.deepEqual(await ids(), [local]);
      if (choice === 'empty') {
        await assert.rejects(client.resolveSyncChoiceAndSync(pending.scope, 'cloud'), /no account data/);
        assert.deepEqual(await ids(), [local]);
        assert.deepEqual(pushed, []);
        return;
      }
      await client.resolveSyncChoiceAndSync(pending.scope, choice);
      if (!mobile) client.db.close();
      client = load(); // fresh engine and bootstrap, same persistent stores
      await sync();
      assert.deepEqual((await ids()).sort(), choice === 'merge' ? [local, remote].sort() : [remote]);
      assert.deepEqual(pushed.map(e => e.id), choice === 'merge' ? [local] : []);
      assert.equal(client.getPendingSyncChoice(), null);
    });
  }
}
