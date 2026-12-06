// Smoke-test the background timer through real Chrome messages from an extension tab.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launch, openTab } from './driver.mjs';

const chrome = await launch(fileURLToPath(new URL('../dist', import.meta.url)));
try {
  const tab = await openTab(chrome);
  const snapshots = await tab.js(`(async () => {
    const request = async (type, payload) => {
      const response = await chrome.runtime.sendMessage({ type, payload });
      if (!response?.ok) throw new Error(response?.error ?? 'no timer response');
      return { status: response.data.status, id: response.data.sessionId };
    };
    const started = await request('timer.start', {
      mode: 'pomodoro', taskId: null, taskTitle: null, ticketId: null, ticketExternalId: null,
    });
    const [paused, read, resumed] = await Promise.all([
      request('timer.pause'), request('timer.getState'), request('timer.resume'),
    ]);
    const stopped = await request('timer.stop');
    return [started, paused, read, resumed, stopped];
  })()`);
  assert.deepEqual(snapshots.map(state => state.status), ['active', 'paused', 'paused', 'active', 'idle']);
  assert.ok(snapshots[0].id);
  assert.ok(snapshots.slice(0, 4).every(state => state.id === snapshots[0].id));
  console.log('Chrome timer: concurrent pause, read and resume serialized; stop returns idle');
} finally {
  chrome.close();
}
