import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTimerQueue } from './timer-queue.ts';

test('timer reads and alarm actions wait for a popup write to finish', async () => {
  const enqueue = createTimerQueue();
  let enter!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  let finish!: () => void;
  const writeDone = new Promise<void>(resolve => { finish = resolve; });
  let status = 'idle';
  const start = enqueue(async () => {
    enter();
    await writeDone;
    status = 'active';
  });
  const read = enqueue(() => status);
  const alarm = enqueue(() => {
    assert.equal(status, 'active');
    status = 'pomo-done';
  });
  await entered;
  assert.equal(status, 'idle');
  finish();
  await start;
  assert.equal(await read, 'active');
  await alarm;
  assert.equal(status, 'pomo-done');
});

test('a rejected timer operation does not poison the queue', async () => {
  const enqueue = createTimerQueue();
  const failure = new Error('storage failed');
  const failed = enqueue(() => { throw failure; });
  const later = enqueue(() => 42);
  await assert.rejects(failed, error => error === failure);
  assert.equal(await later, 42);
});
