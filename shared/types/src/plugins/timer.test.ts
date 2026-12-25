import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requiredAppsVersion } from './apps-version.ts';
import { validatePluginData } from './parse.ts';
import { APP_TIMER_MAX_SECONDS, appClockLabel, appTimerData, appTimerSeconds, timerFields } from './timer.ts';

const app = (field: Record<string, unknown>, kind = 'item') => ({
  schema_version: 1, id: 'clocked', name: 'Clocked', version: '1.0.0',
  collections: [{ key: 'things', kind, fields: [{ key: 'name', type: 'text' }, field] }],
  views: [{ id: 'main', blocks: [{ type: 'text', text: 'Things' }] }],
});
const spent = { key: 'spent', type: 'duration', optional: true, timer: true };

function manifest(field: Record<string, unknown> = spent) {
  const r = validatePluginData(app(field));
  assert.ok(r.ok);
  return r.manifest;
}

const T0 = 1_000_000;
const state = { recordId: 'r', field: 'spent', startedAt: T0 };
const record = (data: Record<string, unknown>) => ({ collection: 'things', data });

test('timer: true only on a duration field of an item collection, and needs Apps 0.6', () => {
  assert.equal(requiredAppsVersion(manifest()), '0.6');
  assert.equal(timerFields(manifest().collections[0]).length, 1);
  for (const bad of [
    app({ key: 'spent', type: 'number', timer: true }),
    app(spent, 'event'),
    app(spent, 'daily'),
    app({ ...spent, timer: false }),
  ]) assert.equal(validatePluginData(bad).ok, false);
});

test('stopping adds the seconds run to the current value', () => {
  const m = manifest();
  assert.equal(appTimerData(m, record({ name: 'a' }), state, T0 + 90_000)!.spent, 1.5);
  assert.equal(appTimerData(m, record({ spent: 30 }), state, T0 + 20_000)!.spent, 30.33);
});

test('a clock set back never subtracts, and max is respected', () => {
  const m = manifest();
  const data = { spent: 30 };
  assert.equal(appTimerData(m, record(data), state, T0 - 3_600_000), data);
  const capped = manifest({ ...spent, max: 60 });
  assert.equal(appTimerData(capped, record({ spent: 59 }), state, T0 + 600_000)!.spent, 60);
  assert.equal(appTimerData(capped, record({ spent: 90 }), state, T0 + 600_000)!.spent, 90);
});

test('a forgotten clock adds 12 hours at most', () => {
  const twoDays = T0 + 48 * 3_600_000;
  assert.equal(appTimerSeconds(state, twoDays), APP_TIMER_MAX_SECONDS);
  assert.equal(appTimerData(manifest(), record({ spent: 30 }), state, twoDays)!.spent, 750);
});

test('a field that lost its clock discards the time', () => {
  assert.equal(appTimerData(manifest({ key: 'spent', type: 'duration', optional: true }), record({}), state, T0 + 60_000), null);
  assert.equal(appTimerData(manifest(), { collection: 'gone', data: {} }, state, T0 + 60_000), null);
});

test('the button reads the total, or the live clock', () => {
  assert.equal(appClockLabel(undefined, null), '0m');
  assert.equal(appClockLabel(95, null), '1h 35m');
  assert.equal(appClockLabel(1.5, 5), '00:01:35');
});
