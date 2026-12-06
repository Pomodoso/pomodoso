import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTimerQueue, runTimerUiEffect } from './timer-queue.ts';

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

test('an unresponsive tab effect cannot hold up the next timer action', async () => {
  const enqueue = createTimerQueue();
  let signal: AbortSignal | undefined;
  const stalled = enqueue(() => runTimerUiEffect(next => {
    signal = next;
    return new Promise<void>(() => {});
  }, 5));
  const read = enqueue(() => signal?.aborted);
  await stalled;
  assert.equal(await read, true);
});

test('a rejected UI effect is best effort', async () => {
  await runTimerUiEffect(() => Promise.reject(new Error('no receiver')));
});
