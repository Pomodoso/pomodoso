import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTimerAlarms } from './timer-alarms.ts';

test('timer alarm names fence old generations and a one-shot claim across worker restarts', async () => {
  let mapping = {};
  const active = new Set<string>();
  const storage = {
    read: async () => ({ ...mapping }),
    write: async (next: object) => { mapping = next; },
    clear: async (name: string) => active.delete(name),
    create: async (name: string) => { active.add(name); },
  };
  const first = createTimerAlarms(storage);
  await first.schedule('pomo-end', 25);
  const [expired] = active;
  assert.ok(expired);
  await first.clearAll();
  const restarted = createTimerAlarms(storage);
  await restarted.schedule('pomo-end', 25);
  const [current] = active;
  assert.ok(current && current !== expired);
  assert.equal(await restarted.claim(expired), null);
  assert.equal(await restarted.claim('pomo-end'), null);
  assert.equal(await restarted.claim(current), 'pomo-end');
  assert.equal(await restarted.claim(current), null);
});

test('pre-update alarms are recognized only if not superseded or cleared', async () => {
  let mapping = {};
  const legacy = createTimerAlarms({
    read: async () => ({ ...mapping }),
    write: async (next: object) => { mapping = next; },
    clear: async () => {}, create: async () => {},
  });
  await legacy.clear('break-end');
  assert.equal(await legacy.claim('break-end'), null);
  assert.equal(await legacy.claim('pomo-end'), 'pomo-end');
  assert.equal(await legacy.claim('pomo-end'), null);
  assert.equal(await legacy.claim('periodic-sync'), null);
});
