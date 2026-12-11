import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launch, openTab, sleep } from './driver.mjs';

const chrome = await launch(fileURLToPath(new URL('../dist', import.meta.url)));
try {
  const tab = await openTab(chrome);
  const request = (type, payload) => tab.js(`(async () => {
    const reply = await chrome.runtime.sendMessage(${JSON.stringify({ type, payload })});
    if (!reply.ok) throw new Error(reply.error);
    return reply.data;
  })()`);
  const start = () => request('timer.start', { mode: 'pomodoro', taskId: null, taskTitle: null, ticketId: null, ticketExternalId: null });
  const endAlarm = () => tab.js(`chrome.alarms.getAll().then(list => list.find(alarm => alarm.name.startsWith('pomodoso-timer/pomo-end/'))?.name)`);
  await start();
  const old = await endAlarm();
  assert.ok(old);
  await request('timer.discardLocalData');
  assert.equal((await request('timer.getState')).status, 'idle');
  assert.equal(await endAlarm(), undefined);
  const current = await start();
  const next = await endAlarm();
  assert.ok(next && next !== old);
  const arm = name => tab.js(`chrome.alarms.create(${JSON.stringify(name)}, { when: Date.now() + 200 })`);
  await arm(old); // Simulate delivery of the superseded alarm while the new timer is active.
  const until = Date.now() + 10000;
  while (await tab.js(`chrome.alarms.get(${JSON.stringify(old)}).then(Boolean)`)) {
    if (Date.now() > until) throw new Error('test alarm did not fire');
    await sleep(100);
  }
  await sleep(500);
  const survived = await request('timer.getState');
  assert.equal(survived.status, 'active');
  assert.equal(survived.sessionId, current.sessionId);
  await arm(next);
  const completeBy = Date.now() + 10000;
  while ((await request('timer.getState')).status === 'active') {
    if (Date.now() > completeBy) throw new Error('current timer alarm did not complete');
    await sleep(100);
  }
  console.log('Chrome timer: stale alarm ignored and current alarm completes the session');
} finally { chrome.close(); }
