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
      PGDATABASE: database, PGCONNECT_TIMEOUT: '5' }, stdio: ['pipe', 'pipe', 'ignore'],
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
  await writer.run('BEGIN;');
  // The writer's row-exclusive lock must make the candidate review give up,
  // rather than queue behind it or continue with a partially held inventory.
  await writer.run('LOCK TABLE habit IN ROW EXCLUSIVE MODE;');
  await guard.run('BEGIN; SET TRANSACTION ISOLATION LEVEL READ COMMITTED;');
  await guard.run(barrier, '55P03');
  await guard.run('ROLLBACK;');
  await writer.run('ROLLBACK;');

  await guard.run('BEGIN; SET TRANSACTION ISOLATION LEVEL READ COMMITTED;');
  await guard.run(barrier);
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
  await writer.run('LOCK TABLE task_order IN ROW EXCLUSIVE MODE NOWAIT;');
  await writer.run('ROLLBACK;');
  console.log('Disposable retention barrier: refuses active writers, blocks each inventory write, leaves plain reads open; no data or epoch changed.');
} finally {
  clearTimeout(watchdog);
  guard.close();
  writer.close();
}
