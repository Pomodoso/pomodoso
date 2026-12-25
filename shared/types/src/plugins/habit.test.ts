import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requiredAppsVersion } from './apps-version.ts';
import { createEvaluator, type EvalContext, type PluginRecord } from './compute.ts';
import { checkUpdate } from './diff.ts';
import { parsePluginExport, serializePluginExport } from './export.ts';
import { HABIT_LINK_KEY, countedRecords, habitDoneTransition, habitFits, habitTakesProgress, type LinkHabit } from './habit.ts';
import { settingsAfterManifestChange } from './habit-link.ts';
import { pluginJsonSchema } from './json-schema.ts';
import { validatePluginData } from './parse.ts';

const base = (habit?: unknown) => ({
  schema_version: 1,
  id: 'reading',
  name: 'Reading',
  version: '1.0.0',
  collections: [
    {
      key: 'book',
      kind: 'item',
      fields: [
        { key: 'title', type: 'text' },
        { key: 'status', type: 'select', options: ['reading', 'read'], default: 'reading' },
        { key: 'time_spent', type: 'duration', optional: true, timer: true },
        { key: 'length', type: 'duration', optional: true },
      ],
    },
  ],
  views: [{ id: 'main', blocks: [{ type: 'form', collection: 'book' }] }],
  ...(habit === undefined ? {} : { habit }),
});
const FULL = {
  label: 'Count toward a reading habit',
  time: { collection: 'book', field: 'time_spent' },
  done: { collection: 'book', when: { status: 'read' } },
};

function manifest(habit: unknown = FULL) {
  const r = validatePluginData(base(habit));
  assert.ok(r.ok, r.ok ? '' : JSON.stringify(r.issues));
  return r.manifest;
}

test('the habit block names a real timer field and a valid `when`, and at least one of them', () => {
  assert.ok(manifest());
  assert.equal(requiredAppsVersion(manifest()), '0.6');
  assert.equal(requiredAppsVersion(manifest({ label: 'x', done: FULL.done })), '0.6');
  for (const bad of [
    { label: 'x' },
    { done: FULL.done },
    { label: 'x', time: { collection: 'nope', field: 'time_spent' } },
    { label: 'x', time: { collection: 'book', field: 'length' } },
    { label: 'x', done: { collection: 'book', when: { nope: 1 } } },
    { label: 'x', done: FULL.done, habit_id: 'abc' },
  ]) {
    assert.equal(validatePluginData(base(bad)).ok, false, JSON.stringify(bad));
  }
  assert.ok(JSON.stringify(pluginJsonSchema()).includes('"habit"'));
});

test('a file cannot declare or read the connection', () => {
  const declared = validatePluginData({ ...base(FULL), settings: [{ key: HABIT_LINK_KEY, type: 'text', label: 'x' }] });
  assert.equal(declared.ok, false);
  const read = validatePluginData({ ...base(FULL), views: [{ id: 'main', blocks: [{ type: 'stat', label: 'x', value: `$${HABIT_LINK_KEY}` }] }] });
  assert.equal(read.ok, false);
  const templated = validatePluginData({ ...base(FULL), views: [{ id: 'main', blocks: [{ type: 'text', text: `{$${HABIT_LINK_KEY}}` }] }] });
  assert.equal(templated.ok, false);
});

test('adding the block is an additive update', () => {
  const prev = manifest();
  const without = validatePluginData(base());
  assert.ok(without.ok);
  const report = checkUpdate(without.manifest, { ...prev, version: '1.0.1' });
  assert.equal(report.kind, 'additive');
  assert.deepEqual(report.issues, []);
});

test('one app export never carries the connection, and an edited one cannot add it', () => {
  const text = serializePluginExport({
    exported_at: '2026-03-15T10:00:00Z',
    plugin: { id: 'p', manifest: manifest(), settings: { 'today:on': true, [HABIT_LINK_KEY]: 'habit-1' }, installed_on: '2026-03-01' },
    records: [],
  });
  assert.ok(!text.includes('habit-1'));
  const parsed = parsePluginExport(text.replace('today:on: true', `today:on: true\n    ${HABIT_LINK_KEY}: habit-2`));
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.value.plugin.settings, { 'today:on': true });
});

const ctx = (records: PluginRecord[] = []): EvalContext => ({
  today: '2026-03-15',
  now: '2026-03-15T10:00:00Z',
  timeZone: 'UTC',
  weekStart: 0,
  installedOn: '2026-03-01',
  settings: {},
  records,
});
const rec = (status?: string): PluginRecord => ({ id: 'r', collection: 'book', created_at: '2026-03-15T09:00:00Z', data: status ? { title: 't', status } : { title: 't' } });

test('done counts on the transition only, a record created matching included', () => {
  const m = manifest();
  assert.ok(createEvaluator(m, ctx()));
  assert.equal(habitDoneTransition(m, undefined, rec('read'), ctx()), true);
  assert.equal(habitDoneTransition(m, rec(), rec('read'), ctx([rec()])), true);
  assert.equal(habitDoneTransition(m, rec('read'), rec('read'), ctx([rec('read')])), false);
  assert.equal(habitDoneTransition(m, rec('read'), rec('reading'), ctx([rec('read')])), false);
  assert.equal(habitDoneTransition(m, undefined, rec(), ctx()), false);
  assert.equal(habitDoneTransition(manifest({ label: 'x', time: FULL.time }), undefined, rec('read'), ctx()), false);
});

test('time goes to time habits, done to the others', () => {
  assert.equal(habitFits(manifest(), { kind: 'counter', timeUnit: true }), true);
  assert.equal(habitFits(manifest(), { kind: 'boolean' }), true);
  const timeOnly = manifest({ label: 'x', time: FULL.time });
  assert.equal(habitFits(timeOnly, { kind: 'counter' }), false);
  assert.equal(habitFits(timeOnly, { kind: 'boolean' }), false);
  assert.equal(habitFits(manifest({ label: 'x', done: FULL.done }), { kind: 'counter', timeUnit: true }), false);
});

test('a deleted, archived, ended or paused habit takes nothing', () => {
  const habit: LinkHabit = { kind: 'boolean', days: [] };
  const none = () => undefined;
  const takes = (h: LinkHabit, logOf: (d: string) => { done: boolean } | undefined = none) => habitTakesProgress(h, logOf, '2026-03-15');
  assert.equal(takes(habit), true);
  assert.equal(takes({ ...habit, deletedAt: 'x' }), false);
  assert.equal(takes({ ...habit, archivedAt: 'x' }), false);
  assert.equal(takes({ ...habit, endDate: '2026-03-14' }), false);
  assert.equal(takes({ ...habit, endDate: '2026-03-15' }), true);
  const run = { ...habit, challengeLengthDays: 21, challengeStartedAt: '2026-03-13' };
  assert.equal(takes(run), false, 'two missed days');
  assert.equal(takes(run, () => ({ done: true })), true);
  assert.equal(takes({ ...run, challengeSkippedDays: ['2026-03-13', '2026-03-14'] }), true);
});

test('counted records are per day', () => {
  const stored = { day: '2026-03-15', ids: ['r'] };
  assert.deepEqual(countedRecords(stored, '2026-03-15'), ['r']);
  assert.deepEqual(countedRecords(stored, '2026-03-16'), []);
  assert.deepEqual(countedRecords(undefined, '2026-03-16'), []);
});

test('a challenge is read as of the day credited, so a clock that crossed midnight counts', () => {
  const run: LinkHabit = { kind: 'counter', timeUnit: true, goal: 60, days: [], challengeLengthDays: 21, challengeStartedAt: '2026-03-13' };
  const log = (days: string[]) => (d: string) => (days.includes(d) ? { count: 60 } : undefined);
  // Done on the 13th, clock started on the 14th and stopped on the 15th.
  assert.equal(habitTakesProgress(run, log(['2026-03-13']), '2026-03-14'), true);
  assert.equal(habitTakesProgress(run, log([]), '2026-03-14'), false, 'an earlier missed day still pauses it');
});

test('done only counts a record of today', () => {
  const m = manifest();
  assert.equal(habitDoneTransition(m, undefined, { ...rec('read'), day: '2026-03-14' }, ctx()), false);
  assert.equal(habitDoneTransition(m, undefined, { ...rec('read'), day: '2026-03-15' }, ctx()), true);
  assert.equal(habitDoneTransition(m, undefined, { ...rec('read'), occurred_at: '2026-03-14T23:00:00Z' }, ctx()), false);
  // The local day, not the UTC one.
  assert.equal(habitDoneTransition(m, undefined, { ...rec('read'), occurred_at: '2026-03-14T23:00:00Z' }, { ...ctx(), timeZone: 'Europe/Madrid' }), true);
});

test('a change in what counts drops the connection; wording and key order do not', () => {
  const settings = { 'today:on': true, [HABIT_LINK_KEY]: 'h' };
  const prev = manifest();
  const reordered = manifest({ done: { when: { status: 'read' }, collection: 'book' }, time: { field: 'time_spent', collection: 'book' }, label: 'Other words' });
  assert.equal(settingsAfterManifestChange(settings, prev, reordered), settings);
  for (const next of [
    manifest({ label: 'x', time: FULL.time }),
    manifest({ label: 'x', done: FULL.done }),
    manifest({ ...FULL, done: { collection: 'book', when: { status: 'reading' } } }),
    { ...prev, habit: undefined },
  ]) {
    assert.deepEqual(settingsAfterManifestChange(settings, prev, next), { 'today:on': true });
    assert.deepEqual(settingsAfterManifestChange(settings, next, prev), { 'today:on': true });
  }
});
