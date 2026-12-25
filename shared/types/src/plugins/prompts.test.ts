import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { PluginRecord } from './compute.ts';
import { addDays, localDayOf } from './dates.ts';
import type { PluginHook, PluginManifest } from './manifest.ts';
import { EMPTY_PROMPT_STATE, breakKey, earlierDayQuestion, hookId, localNoon, pendingDayEnd, pickBreakPrompt, promptDay, promptHooks } from './prompts.ts';
import type { PluginRow } from './rows.ts';

function plugin(id: string, hooks: PluginHook[], extra: Partial<PluginRow> = {}): PluginRow {
  return {
    id,
    slug: id,
    source: 'file',
    manifest: { hooks } as unknown as PluginManifest,
    settings: {},
    enabled: true,
    autoUpdate: false,
    installedOn: '2026-10-01',
    createdAt: `2026-10-01T00:00:0${id.length}Z`,
    updatedAt: '2026-10-01T00:00:00Z',
    ...extra,
  };
}

const smoke = plugin('a', [
  { on: 'pomodoro_end', ask: 'Smoked?', yes: { add: 'cigarette' } },
  { on: 'weekly_report', line: 'x' },
]);
const water = plugin('bb', [{ on: 'pomodoro_end', ask: 'Water?', yes: { add: 'glass' } }]);
const pixels = plugin('ccc', [{ on: 'day_end', ask: 'How was today?', pick: { collection: 'day_state', field: 'state' } }]);

test('prompt hooks come from live, enabled plugins for that event only', () => {
  const off = plugin('dddd', [{ on: 'pomodoro_end', ask: 'Off?', yes: { add: 'x' } }], { enabled: false });
  const gone = plugin('eeeee', [{ on: 'pomodoro_end', ask: 'Gone?', yes: { add: 'x' } }], { deletedAt: '2026-10-02T00:00:00Z' });
  assert.deepEqual(promptHooks([water, smoke, pixels, off, gone], 'pomodoro_end').map((c) => c.hook.ask), ['Smoked?', 'Water?']);
  assert.deepEqual(promptHooks([smoke, pixels], 'day_end').map((c) => c.hook.ask), ['How was today?']);
});

test('one question per break, rotating between plugins, stable within a break', () => {
  const cands = promptHooks([smoke, water], 'pomodoro_end');
  let s = pickBreakPrompt(cands, EMPTY_PROMPT_STATE, breakKey(null, '2026-10-28', 1));
  assert.equal(s.break?.hook, hookId('a', 0));
  // Reopening the popup in the same break keeps the same question.
  assert.equal(pickBreakPrompt(cands, s, breakKey(null, '2026-10-28', 1)), s);
  s = pickBreakPrompt(cands, { ...s, break: { ...s.break!, done: true } }, breakKey(null, '2026-10-28', 2));
  assert.equal(s.break?.hook, hookId('bb', 0));
  assert.equal(s.break?.done, false);
  s = pickBreakPrompt(cands, s, breakKey(null, '2026-10-28', 3));
  assert.equal(s.break?.hook, hookId('a', 0));
});

test('a break with no plugin questions records no hook', () => {
  const s = pickBreakPrompt([], EMPTY_PROMPT_STATE, breakKey(null, '2026-10-28', 1));
  assert.equal(s.break?.hook, null);
});

test('day_end asks about yesterday until it is answered or dismissed', () => {
  const cands = promptHooks([pixels], 'day_end');
  const day = (state: string | undefined): PluginRecord[] =>
    state === undefined ? [] : [{ id: 'r', collection: 'day_state', day: '2026-10-27', created_at: '2026-10-27T22:00:00Z', data: { state } }];
  assert.equal(pendingDayEnd(cands, EMPTY_PROMPT_STATE, '2026-10-27', () => day(undefined))?.candidate.hook.ask, 'How was today?');
  assert.equal(pendingDayEnd(cands, EMPTY_PROMPT_STATE, '2026-10-27', () => day('great'))?.day, '2026-10-26');
  const dismissed = { ...EMPTY_PROMPT_STATE, dayEnd: { [hookId('ccc', 0)]: '2026-10-27' } };
  assert.equal(pendingDayEnd(cands, dismissed, '2026-10-27', () => []), undefined);
  // Installed today: there's no yesterday to ask about.
  const fresh = promptHooks([{ ...pixels, installedOn: '2026-10-28' }], 'day_end');
  assert.equal(pendingDayEnd(fresh, EMPTY_PROMPT_STATE, '2026-10-27', () => []), undefined);
});

const daily = (day: string, data: Record<string, unknown> = { state: 'ok' }, extra: Partial<PluginRecord> = {}): PluginRecord =>
  ({ id: day, collection: 'day_state', day, created_at: `${day}T22:00:00Z`, data, ...extra });

/** Answers each question as the card does, and returns the days asked in order. */
function answerAll(plugins: PluginRow[], yesterday: string, state = EMPTY_PROMPT_STATE) {
  const cands = promptHooks(plugins, 'day_end');
  const records: Record<string, PluginRecord[]> = {};
  const asked: string[] = [];
  for (let next; (next = pendingDayEnd(cands, state, yesterday, (id) => records[id] ?? [])); ) {
    asked.push(`${next.day.slice(5)} ${next.candidate.plugin.id}`);
    (records[next.candidate.plugin.id] ??= []).push(daily(next.day));
  }
  return asked;
}

test('a day_end pick asks about the last 7 days, newest first, app by app within a day', () => {
  const other = plugin('dddd', pixels.manifest.hooks!);
  assert.deepEqual(answerAll([pixels], '2026-10-27'), ['10-27 ccc', '10-26 ccc', '10-25 ccc', '10-24 ccc', '10-23 ccc', '10-22 ccc', '10-21 ccc']);
  assert.deepEqual(answerAll([pixels, other], '2026-10-27').slice(0, 4), ['10-27 ccc', '10-27 dddd', '10-26 ccc', '10-26 dddd']);
});

test('nothing is asked about days before the install day', () => {
  assert.deepEqual(answerAll([{ ...pixels, installedOn: '2026-10-26' }], '2026-10-27'), ['10-27 ccc', '10-26 ccc']);
});

test('a closed day closes every day before it', () => {
  const closed = (day: string) => ({ ...EMPTY_PROMPT_STATE, dayEnd: { [hookId('ccc', 0)]: day } });
  assert.deepEqual(answerAll([pixels], '2026-10-27', closed('2026-10-27')), []);
  assert.deepEqual(answerAll([pixels], '2026-10-27', closed('2026-10-25')), ['10-27 ccc', '10-26 ccc']);
});

test('a filled day is skipped; a deleted or empty record is not an answer', () => {
  const cands = promptHooks([pixels], 'day_end');
  const ask = (records: PluginRecord[]) => pendingDayEnd(cands, EMPTY_PROMPT_STATE, '2026-10-27', () => records)?.day;
  assert.equal(ask([daily('2026-10-27'), daily('2026-10-26')]), '2026-10-25');
  assert.equal(ask([daily('2026-10-27', { state: 'ok' }, { deleted_at: '2026-10-28T00:00:00Z' })]), '2026-10-27');
  for (const data of [{}, { state: '' }, { state: null }]) assert.equal(ask([daily('2026-10-27', data)]), '2026-10-27');
});

test('a day_end yes only asks about yesterday', () => {
  const yes = plugin('a', [{ on: 'day_end', ask: 'Smoked?', yes: { add: 'x' } }]);
  const cands = promptHooks([yes], 'day_end');
  assert.deepEqual(pendingDayEnd(cands, EMPTY_PROMPT_STATE, '2026-10-27', () => []), { candidate: cands[0], day: '2026-10-27', moreDays: false });
  const closed = { ...EMPTY_PROMPT_STATE, dayEnd: { [hookId('a', 0)]: '2026-10-27' } };
  assert.equal(pendingDayEnd(cands, closed, '2026-10-27', () => []), undefined);
});

test('moreDays says whether the same question is open for other days', () => {
  const cands = promptHooks([pixels], 'day_end');
  const rest = [1, 2, 3, 4, 5, 6].map((back) => daily(addDays('2026-10-27', -back)));
  assert.equal(pendingDayEnd(cands, EMPTY_PROMPT_STATE, '2026-10-27', () => [])?.moreDays, true);
  assert.equal(pendingDayEnd(cands, EMPTY_PROMPT_STATE, '2026-10-27', () => rest)?.moreDays, false);
});

test('a prompt day reads as its calendar date in any timezone', () => {
  const tz = process.env['TZ'];
  try {
    for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      process.env['TZ'] = zone;
      assert.equal(promptDay('2026-12-23'), 'Wed, Dec 23');
    }
  } finally {
    if (tz === undefined) delete process.env['TZ'];
    else process.env['TZ'] = tz;
  }
});

test('the question for an earlier day names the field, so two picks of one app differ', () => {
  const manifest = {
    collections: [{ key: 'day_state', fields: [{ key: 'mood', type: 'select', label: 'Mood' }, { key: 'sleep_quality', type: 'select' }] }],
    hooks: ['mood', 'sleep_quality'].map((field) => ({ on: 'day_end', ask: 'How was it?', pick: { collection: 'day_state', field } })),
  } as unknown as PluginManifest;
  const cands = promptHooks([{ ...pixels, manifest }], 'day_end');
  assert.deepEqual(cands.map((c) => earlierDayQuestion(c, '2026-12-23')), [
    "You haven't filled in Mood for Wed, Dec 23",
    "You haven't filled in Sleep quality for Wed, Dec 23",
  ]);
});

test('turns go by app: an app with two questions alternates them in its own turns', () => {
  const two = plugin('a', [
    { on: 'pomodoro_end', ask: 'Q1?', yes: { add: 'x' } },
    { on: 'pomodoro_end', ask: 'Q2?', yes: { add: 'x' } },
  ]);
  const cands = promptHooks([two, water], 'pomodoro_end');
  let s = EMPTY_PROMPT_STATE;
  const asked: string[] = [];
  for (let i = 1; i <= 4; i++) {
    s = pickBreakPrompt(cands, s, `k${i}`);
    asked.push(cands.find((c) => hookId(c.plugin.id, c.index) === s.break?.hook)!.hook.ask);
  }
  assert.deepEqual(asked, ['Q1?', 'Water?', 'Q2?', 'Water?']);
});

test('the break key follows the pomodoro session, so midnight does not start a new break', () => {
  assert.equal(breakKey('s1', '2026-10-28', 5), breakKey('s1', '2026-10-29', 0));
  assert.notEqual(breakKey('s1', '2026-10-28', 5), breakKey('s2', '2026-10-28', 5));
});

test('an answer about yesterday lands on yesterday, across daylight-saving changes', () => {
  for (const [day, tz] of [['2026-03-08', 'America/New_York'], ['2026-11-01', 'America/New_York'], ['2026-10-04', 'Australia/Sydney'], ['2026-10-27', 'America/Argentina/Buenos_Aires'], ['2026-10-27', 'Pacific/Kiritimati']]) {
    assert.equal(localDayOf(localNoon(day!, tz!), tz!), day, `${day} ${tz}`);
  }
});
