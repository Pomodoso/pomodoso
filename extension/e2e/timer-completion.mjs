// Exercise timer completion in the real service worker, with no popup app running.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launch, openTab, sleep } from './driver.mjs';
import { seedTasks } from './fixtures.mjs';

const chrome = await launch(fileURLToPath(new URL('../dist', import.meta.url)));
try {
  const ui = await openTab(chrome);
  await seedTasks(ui, ['Recorded in worker']);
  await chrome.send('Target.closeTarget', { targetId: ui.targetId });
  const { targetId } = await chrome.send('Target.createTarget', {
    url: `chrome-extension://${chrome.extensionId}/popup/mini.html`,
  });
  const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
  const js = async expression => {
    const result = await chrome.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'browser evaluation failed');
    return result.result.value;
  };
  const readyBy = Date.now() + 5000;
  while (await js('location.protocol') !== 'chrome-extension:') {
    if (Date.now() > readyBy) throw new Error(`extension fixture did not load: ${await js('location.href')}`);
    await sleep(100);
  }
  const task = `(new Promise((resolve, reject) => {
    const req = indexedDB.open('pomodoso');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const query = db.transaction('tasks').objectStore('tasks').getAll();
      query.onsuccess = () => { db.close(); resolve(query.result.find(row => row.title === 'Recorded in worker')); };
      query.onerror = () => { db.close(); reject(query.error); };
    };
  }))`;
  const started = await js(`(async () => {
    const row = await ${task};
    const response = await chrome.runtime.sendMessage({ type: 'timer.start', payload: {
      mode: 'pomodoro', taskId: row.id, taskTitle: row.title, ticketId: null, ticketExternalId: null,
    } });
    if (!response.ok) throw new Error(response.error);
    return response.data;
  })()`);
  assert.equal(started.status, 'active');
  await sleep(1150);
  const complete = `chrome.runtime.sendMessage({ type: 'timer.complete' })`;
  const completed = await js(complete);
  assert.equal(completed.data.status, 'pomo-done');
  assert.equal(completed.data.pendingSegment, null);
  const first = (await js(task)).timeLogs;
  assert.equal(first.length, 1);
  assert.equal(first[0].mode, 'pomodoro');
  assert.equal(first[0].startedAt, new Date(started.taskSegmentStartedAt).toISOString());

  // Simulate the worker dying after committing Dexie but before updating
  // chrome.storage: retry from the same authoritative pre-completion state.
  await js(`chrome.storage.local.set({ timerState: ${JSON.stringify(started)} })`);
  await js(complete);
  assert.deepEqual((await js(task)).timeLogs, first);
  console.log('Chrome timer: completion without popup recorded exactly once, including a retry');
} finally { chrome.close(); }
