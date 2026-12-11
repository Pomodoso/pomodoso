// Disposable PostgreSQL experiment, not an operator command for production.
// Compare a brief storage-level barrier with the rejected hot-path locking PRs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const raw = process.env.DATABASE_URL;
if (!raw) throw new Error('DATABASE_URL must name a loopback disposable PostgreSQL database');
const url = new URL(raw);
const database = url.pathname.slice(1);
if (!['postgres:', 'postgresql:'].includes(url.protocol)
    || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    || !/^pomodoso_mcp_e2e_[a-z0-9_]+$/.test(database) || url.search || url.hash) {
  throw new Error('refusing a non-loopback or non-disposable database URL');
}

const tables = [
  '"user"', 'achievement', 'agent', 'agent_sync', 'detection_rule', 'device', 'habit', 'habit_log',
  'meeting', 'plugin', 'plugin_record', 'pomodoro_session', 'project', 'subscription', 'task',
  'task_order', 'user_setting', 'workspace', 'workspace_member',
];
const barrier = `LOCK TABLE ${tables.join(',')} IN SHARE ROW EXCLUSIVE MODE NOWAIT;`;

function session() {
  // Use only the validated loopback settings (no inherited PGSERVICE or
  // PGHOSTADDR). Credentials never go into the command line or output.
  const child = spawn('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=0'], {
    env: { PATH: process.env.PATH, PGHOST: url.hostname.replace(/^\[|\]$/g, ''), PGPORT: url.port || '5432',
      PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
      PGDATABASE: database, PGCONNECT_TIMEOUT: '5', PGOPTIONS: '-c lock_timeout=2s -c idle_in_transaction_session_timeout=15s' }, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let seq = 0;
  return {
    async run(sql, expected = '00000') {
      const marker = `__pomodoso_retention_${++seq}__`;
      child.stdin.write(`${sql}\n\\echo ${marker} :SQLSTATE\n`);
      const output = [];
      while (true) {
        const line = await lines.next();
        if (line.done) throw new Error('disposable PostgreSQL session closed');
        if (line.value.startsWith(`${marker} `)) {
          assert.equal(line.value.split(' ')[1], expected, sql);
          return output;
        }
        output.push(line.value);
      }
    },
    close() { child.kill(); },
  };
}

const guard = session();
const writer = session();
// A failure cannot leave a long-lived open transaction behind.
const watchdog = setTimeout(() => { guard.close(); writer.close(); }, 10000);
try {
  assert.deepEqual(await guard.run('SELECT current_database();'), [database]);
  assert.deepEqual(await guard.run('SELECT count(*) FROM "user";'), ['0'], 'use an empty migrated database');
  const catalog = await guard.run(`WITH RECURSIVE deps(oid) AS (
    SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace
      AND relname IN ('agent_mirror_rows', 'agent_mirror_foreign_ref_accounts')
    UNION
    SELECT d.refobjid FROM deps
    JOIN pg_rewrite r ON r.ev_class = deps.oid
    JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = r.oid AND d.refclassid = 'pg_class'::regclass
  ) SELECT quote_ident(c.relname) FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
      AND (c.oid IN (SELECT oid FROM deps) OR EXISTS (SELECT 1 FROM pg_attribute a
        WHERE a.attrelid=c.oid AND a.attname='agent_mirror' AND NOT a.attisdropped));`);
  assert.ok(catalog.includes('task') && catalog.includes('habit'), 'expected mirror inventory in the catalog');
  for (const table of catalog) assert.ok(tables.includes(table), `barrier omits inventory relation ${table}`);

  await writer.run('BEGIN;');
  // A session that already holds a row-exclusive table lock makes the
  // barrier give up rather than queue or retain a partial inventory.
  await writer.run('LOCK TABLE habit IN ROW EXCLUSIVE MODE;');
  await guard.run('BEGIN; SET TRANSACTION ISOLATION LEVEL READ COMMITTED;');
  await guard.run(barrier, '55P03');
  await guard.run('ROLLBACK;');
  await writer.run('ROLLBACK;');

  // Model the sync path before it reaches its first write: an account
  // SELECT FOR NO KEY UPDATE only takes ROW SHARE on the user table.
  await writer.run('BEGIN;');
  await writer.run('SELECT id FROM "user" WHERE false FOR NO KEY UPDATE;');
  await writer.run('SELECT sync_epoch FROM agent_sync WHERE false;');
  await guard.run('BEGIN; SET TRANSACTION ISOLATION LEVEL READ COMMITTED;');
  await guard.run(barrier);
  await writer.run('ROLLBACK;');
  for (const table of tables) {
    await writer.run('BEGIN;');
    await writer.run(`LOCK TABLE ${table} IN ROW EXCLUSIVE MODE NOWAIT;`, '55P03');
    await writer.run('ROLLBACK;');
  }
  await writer.run("BEGIN; SET LOCAL lock_timeout = '100ms';");
  await writer.run('UPDATE task_order SET today_ids = today_ids WHERE false;', '55P03');
  await writer.run('ROLLBACK;');
  assert.deepEqual(await writer.run('SELECT count(*) FROM habit;'), ['0'], 'plain reads still pass the barrier');
  await guard.run('ROLLBACK;');
  await writer.run('BEGIN;');
  await writer.run(`LOCK TABLE ${tables.join(',')} IN ROW EXCLUSIVE MODE NOWAIT;`);
  await writer.run('ROLLBACK;');
  console.log('Disposable retention barrier: conflicts with write locks, not with pre-write account checks or plain reads; no data or epoch changed.');
} finally {
  clearTimeout(watchdog);
  guard.close();
  writer.close();
}
