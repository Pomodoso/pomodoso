// An app connected to a habit, driven through the extension's own screens:
// install, connect, mark an entry done, run the app's clock, and check the
// habit's log. Apps need a session, so build against this script's stub:
//   VITE_SUPABASE_URL=http://127.0.0.1:54329 VITE_SUPABASE_ANON_KEY=e2e pnpm --filter extension build:dev
//   node extension/e2e/apps-habit.mjs
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, openTab, sleep } from './driver.mjs';

const user = { id: '11111111-1111-4111-8111-111111111111', aud: 'authenticated', role: 'authenticated', email: 'e2e@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const expires = Math.floor(Date.now() / 1000) + 3600;
const session = { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: user.id, exp: expires, role: 'authenticated' })}.e2e`, refresh_token: 'e2e', token_type: 'bearer', expires_in: 3600, expires_at: expires, user };
const stub = createServer((req, res) => {
  res.writeHead(req.method === 'OPTIONS' ? 204 : 200, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'content-type': 'application/json' });
  res.end(req.method === 'OPTIONS' ? '' : JSON.stringify(req.url.startsWith('/auth/v1/user') ? user : session));
}).listen(54329);

const APP = fileURLToPath(new URL('../../shared/types/src/plugins/examples/reading-list.yaml', import.meta.url));
const chrome = await launch(fileURLToPath(new URL('../dist', import.meta.url)));
try {
  let ui = await openTab(chrome);
  const idb = (body) => ui.js(`new Promise((resolve, reject) => {
    const req = indexedDB.open('pomodoso');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const done = (v) => { db.close(); resolve(v); };
      const all = (store) => new Promise((ok) => { const q = db.transaction(store).objectStore(store).getAll(); q.onsuccess = () => ok(q.result); });
      const put = (store, value) => new Promise((ok) => { const t = db.transaction(store, 'readwrite'); t.objectStore(store).put(value); t.oncomplete = () => ok(); });
      (async () => { ${body} })().then(done, reject);
    };
  })`);
  const click = async (pattern) => {
    assert.ok(await ui.clickButton(pattern), `no button ${pattern}`);
    await sleep(900);
  };
  const text = () => ui.js('document.body.innerText');

  await click('/Start empty/');
  await sleep(2000);
  const ts = new Date().toISOString();
  const habit = (id, name, extra) => ({ id, name, icon: 'book', streakLabel: '', days: [], workspaceId: null, createdAt: ts, updatedAt: ts, ...extra });
  await idb(`
    await put('habits', ${JSON.stringify(habit('h-time', 'Read 20 minutes', { kind: 'counter', timeUnit: true, goal: 1200, unitAmount: 60 }))});
    await put('habits', ${JSON.stringify(habit('h-check', 'Read today', { kind: 'boolean' }))});
    await put('habits', ${JSON.stringify(habit('h-gone', 'Old habit', { kind: 'boolean', archivedAt: ts }))});
    await put('settings', { key: 'auth_session', value: ${JSON.stringify(session)} });
  `);
  await ui.js('location.reload()');
  await sleep(5000);

  await click('/^Apps/');
  await click('/Install from a file|Add an app from a file/');
  await ui.setFileInput('input[type=file]', APP);
  await sleep(1500);
  assert.match(await text(), /Can count toward a habit/);
  await click('/^Install$/');

  const plugin = async () => (await idb(`return all('plugins')`))[0];
  assert.equal((await plugin()).settings['habit:link'], undefined, 'installing must not connect anything');

  const openSettings = async () => {
    assert.ok(await ui.js(`(() => { const b = document.querySelector('button[aria-label="App settings"]'); b?.click(); return Boolean(b); })()`), 'settings button');
    await sleep(900);
  };
  const back = async () => {
    await ui.js(`document.querySelector('button[aria-label="Back"]').click()`);
    await sleep(900);
  };
  const connect = async (id) => {
    await openSettings();
    const options = await ui.js(`[...document.querySelector('select option[value=""]').parentElement.options].map(o => o.textContent)`);
    assert.deepEqual(options.filter((o) => !o.includes('unavailable')).sort(), ['Not connected', 'Read 20 minutes', 'Read today']);
    await ui.js(`(() => { const s = document.querySelector('select option[value=""]').parentElement; const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(s, ${JSON.stringify(id)}); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await sleep(900);
    assert.equal((await plugin()).settings['habit:link'], id);
    await back();
  };
  const addLink = async (title) => {
    const p = await plugin();
    await idb(`await put('pluginRecords', ${JSON.stringify({ id: `r-${title}`, pluginId: p.id, collection: 'link', data: { title, kind: 'article', status: 'to_read' }, createdAt: ts, updatedAt: ts })})`);
    // Written behind Dexie's back: reopen the app so it reads it.
    await ui.js('location.reload()');
    await sleep(5000);
    await click('/^Apps/');
    await ui.js(`[...document.querySelectorAll('div,button,span')].reverse().find(e => e.innerText?.trim().startsWith('Reading list'))?.click()`);
    await sleep(1500);
    assert.match(await text(), new RegExp(title), 'app screen: ' + await text());
  };
  const log = async (habitId) => (await idb(`return all('habitHistory')`)).find((r) => r.habitId === habitId);

  // Done → the checkbox habit.
  await connect('h-check');
  await addLink('First');
  assert.equal(await log('h-check'), undefined);
  // The row's swipe action, not the "Done" tab above it.
  assert.ok(await ui.js(`(() => { const b = [...document.querySelectorAll('button,[role=button]')].filter(x => x.innerText.trim() === 'Done').at(-1); b?.click(); return Boolean(b); })()`));
  await sleep(1000);
  assert.equal((await log('h-check'))?.done, true, `the check habit is ticked: ${await text()}`);

  // Time → the time habit, the same seconds as the record.
  await connect('h-time');
  await addLink('Second');
  const clock = (verb) => ui.js(`(() => { const b = document.querySelector('[aria-label^="${verb} the clock"]'); b?.click(); return Boolean(b); })()`);
  assert.ok(await clock('Start'), 'no clock');
  await sleep(1500);
  await ui.js(`chrome.storage.local.get('app_timer').then(r => chrome.storage.local.set({ app_timer: { ...r.app_timer, startedAt: Date.now() - 720000 } }))`);
  await sleep(1200);
  assert.ok(await clock('Stop'), 'no running clock');
  await sleep(2000);
  const seconds = (await log('h-time'))?.count;
  assert.ok(seconds >= 720 && seconds < 735, `12 minutes on the habit, got ${seconds}`);
  const record = (await idb(`return all('pluginRecords')`)).find((r) => r.id === 'r-Second');
  assert.ok(record.data.time_spent >= 12, 'and on the record');

  // A backup carries the connection; the counted-today marker stays behind.
  const settings = await idb(`return all('settings')`);
  assert.ok(settings.some((s) => s.key === 'app_habit_counted'));
  // An update that changes what counts says so, and drops the connection.
  assert.equal((await plugin()).settings['habit:link'], 'h-time');
  const next = join(tmpdir(), 'pomodoso-reading-next.yaml');
  writeFileSync(next, readFileSync(APP, 'utf8').replace('version: 1.5.0', 'version: 1.6.0').replace(/^  done: \{ collection: link.*\n/m, ''));
  await ui.js('location.reload()');
  await sleep(5000);
  await click('/^Apps/');
  await click('/Add an app from a file|Install from a file/');
  await ui.setFileInput('input[type=file]', next);
  await sleep(1500);
  assert.match(await text(), /disconnected from yours/);
  await click('/^Update$/');
  assert.equal((await plugin()).manifest.version, '1.6.0');
  assert.equal((await plugin()).settings['habit:link'], undefined);

  console.log('Apps + habit: off on install, check ticked on done, clock time added, archived habit not offered, update disconnects');
} finally {
  chrome.close();
  stub.close();
}
