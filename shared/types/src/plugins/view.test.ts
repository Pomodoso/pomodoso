import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import type { PluginManifest } from './manifest.ts';
import { createEvaluator, type PluginRecord } from './compute.ts';
import { parsePluginFile, validatePluginData } from './parse.ts';
import {
  applyRules,
  reportLines,
  fieldOptions,
  formatStat,
  humanize,
  initialRecordData,
  missingFields,
  optionsSettingKey,
  dropSlot,
  positionChanges,
  recordPosition,
  sortByPosition,
  POSITION_KEY,
  showsOnToday,
  sortTodayApps,
  todayOrderChanges,
  SHOW_ON_TODAY_KEY,
  TODAY_ORDER_KEY,
} from './view.ts';

function parsed(data: unknown): PluginManifest {
  const r = validatePluginData(data);
  if (!r.ok) assert.fail(JSON.stringify(r.issues));
  return r.manifest;
}

function example(name: string): PluginManifest {
  const r = parsePluginFile(readFileSync(new URL(`./examples/${name}.yaml`, import.meta.url), 'utf8'));
  if (!r.ok) assert.fail(JSON.stringify(r.issues));
  return r.manifest;
}

const ctx = { today: '2026-10-21', now: '2026-10-21T15:00:00Z', timeZone: 'UTC', weekStart: 0, installedOn: '2026-10-01' };

test('keys read as sentences', () => {
  assert.equal(humanize('after_meal'), 'After meal');
  assert.equal(humanize('to_read'), 'To read');
  assert.equal(humanize('image_url'), 'Image URL');
});

test('a user_editable select reads the user options from settings, else the file', () => {
  const m = example('year-in-pixels');
  const field = m.collections[0]!.fields.find((f) => f.key === 'state')!;
  assert.deepEqual(fieldOptions('day_state', field, {})[0], { value: 'great', label: 'Great', color: '#2D8A7A' });

  const mine = [{ value: 'calm', label: 'Calm', color: '#000000' }];
  assert.deepEqual(fieldOptions('day_state', field, { [optionsSettingKey('day_state', 'state')]: mine }), mine);
  // A malformed override falls back to the file's options instead of showing nothing.
  assert.equal(fieldOptions('day_state', field, { [optionsSettingKey('day_state', 'state')]: 'oops' }).length, field.options!.length);
});

test('options of a plain select ignore settings and get humanized labels', () => {
  const m = example('quit-smoking');
  const trigger = m.collections[0]!.fields.find((f) => f.key === 'trigger')!;
  const opts = fieldOptions('cigarette', trigger, { [optionsSettingKey('cigarette', 'trigger')]: [{ value: 'x', label: 'X' }] });
  assert.deepEqual(opts[2], { value: 'after_meal', label: 'After meal' });
});

test('a new record starts from defaults with set on top, and reports what is missing', () => {
  const book = example('bookshelf').collections[0]!;
  const data = initialRecordData(book, { author: 'Le Guin' });
  assert.deepEqual(data, { status: 'want', author: 'Le Guin' });
  assert.deepEqual(missingFields(book, data).map((f) => f.key), ['title']);
  assert.deepEqual(missingFields(book, { ...data, title: '  ' }).map((f) => f.key), ['title']);
  assert.deepEqual(missingFields(book, { ...data, title: 'Dune' }).map((f) => f.key), []);
});

const book = (id: string, data: Record<string, unknown>, created_at = '2026-10-01T12:00:00Z'): PluginRecord => ({ id, collection: 'book', created_at, data });
const rulesCtx = { ...ctx, records: [] as PluginRecord[] };

test('a rule stamps the date when a book becomes read, once', () => {
  const m = example('bookshelf');
  const created = applyRules(m, undefined, book('a', { title: 'Dune', status: 'read' }), rulesCtx);
  assert.equal(created.finished_on, '2026-10-21');

  const reading = book('a', { title: 'Dune', status: 'reading' });
  assert.equal(applyRules(m, undefined, reading, rulesCtx).finished_on, undefined);

  const marked = book('a', applyRules(m, reading, { ...reading, data: { ...reading.data, status: 'read' } }, rulesCtx));
  assert.equal(marked.data.finished_on, '2026-10-21');

  // Already read: editing the rating later doesn't move the date.
  const later = { ...rulesCtx, today: '2026-11-02' };
  const edited = applyRules(m, marked, { ...marked, data: { ...marked.data, rating: 5 } }, later);
  assert.equal(edited.finished_on, '2026-10-21');
});

test('only_if_empty keeps a date the user set', () => {
  const m = example('bookshelf');
  const out = applyRules(m, book('a', { title: 'Dune', status: 'reading' }), book('a', { title: 'Dune', status: 'read', finished_on: '2026-09-30' }), rulesCtx);
  assert.equal(out.finished_on, '2026-09-30');
});

test('rule references see the other records, and the record keeps its own dates', () => {
  const m = parsed({
    schema_version: 1,
    id: 'queue',
    name: 'Queue',
    version: '1.0.0',
    collections: [
      { key: 'book', kind: 'item', fields: [{ key: 'title', type: 'text' }, { key: 'position', type: 'number', optional: true }] },
      { key: 'mood', kind: 'daily', fields: [{ key: 'state', type: 'text' }, { key: 'today', type: 'boolean', optional: true }] },
    ],
    computed: { book_count: { count: 'book' } },
    rules: [
      { collection: 'book', when: { title: { exists: true } }, set: { position: '$book_count' } },
      { collection: 'mood', when: { day: '$today_date' }, set: { today: true } },
    ],
    views: [{ id: 'main', blocks: [{ type: 'text', text: 'x' }] }],
  });
  const stored = [book('a', { title: 'A' }), book('b', { title: 'B' })];
  assert.equal(applyRules(m, undefined, book('c', { title: 'C' }), { ...rulesCtx, records: stored }).position, 3);

  const yesterday: PluginRecord = { id: 'd', collection: 'mood', day: '2026-10-20', created_at: '2026-10-21T12:00:00Z', data: { state: 'ok' } };
  assert.equal(applyRules(m, undefined, yesterday, rulesCtx).today, undefined);
  assert.equal(applyRules(m, undefined, { ...yesterday, day: '2026-10-21' }, rulesCtx).today, true);
});

test('a required field the record predates counts as filled by its default', () => {
  const c = { key: 'book', kind: 'item' as const, fields: [{ key: 'title', type: 'text' as const }, { key: 'status', type: 'text' as const, default: 'want' }] };
  assert.deepEqual(missingFields(c, { title: 'Dune' }).map((f) => f.key), []);
  assert.deepEqual(missingFields(c, { title: 'Dune', status: '' }).map((f) => f.key), ['status']);
});

test('stats read naturally', () => {
  const now = '2026-10-21T15:00:00Z';
  assert.equal(formatStat(5, 'number', now), '5');
  assert.equal(formatStat(2.25, 'number', now), '2.3');
  assert.equal(formatStat(null, 'number', now), '—');
  assert.equal(formatStat(-0.337, 'percent', now), '-34%');
  assert.equal(formatStat(0.2, 'percent', now), '+20%');
  assert.equal(formatStat(1, 'days', now), '1 day');
  assert.equal(formatStat(8, 'days', now), '8 days');
  assert.equal(formatStat(95, 'duration', now), '1h 35m');
  assert.equal(formatStat('2026-10-21T14:58:30Z', 'time_ago', now), '1m ago');
  assert.equal(formatStat('2026-10-21T12:45:00Z', 'time_ago', now), '2h 15m ago');
  assert.equal(formatStat('2026-10-18T15:00:00Z', 'time_ago', now), '3 days ago');
  assert.equal(formatStat('2026-10-21', 'date', now), 'Oct 21, 2026');
  assert.equal(formatStat(['a', 'b'], 'number', now), 'a, b');
});

test('only_if_empty counts a field default as a value', () => {
  const m = parsed({
    schema_version: 1,
    id: 'tasks',
    name: 'Tasks',
    version: '1.0.0',
    collections: [{ key: 'task', kind: 'item', fields: [{ key: 'title', type: 'text' }, { key: 'urgent', type: 'boolean', optional: true }, { key: 'priority', type: 'number', default: 5 }] }],
    rules: [{ collection: 'task', when: { urgent: true }, set: { priority: 1 }, only_if_empty: true }],
    views: [{ id: 'main', blocks: [{ type: 'text', text: 'x' }] }],
  });
  const old: PluginRecord = { id: 't', collection: 'task', created_at: '2026-10-01T12:00:00Z', data: { title: 'A' } };
  const out = applyRules(m, old, { ...old, data: { title: 'A', urgent: true } }, rulesCtx);
  assert.equal(out.priority, undefined);
});

test('Today shows only when the file has a widget and the user turned it on', () => {
  const pixels = example('year-in-pixels');
  assert.equal(showsOnToday(pixels, {}), false);
  assert.equal(showsOnToday(pixels, { [SHOW_ON_TODAY_KEY]: true }), true);
  const { today: _, ...noToday } = pixels;
  assert.equal(showsOnToday(noToday, { [SHOW_ON_TODAY_KEY]: true }), false);
});

test('report hooks fill their templates', () => {
  const m = example('quit-smoking');
  const ev = createEvaluator(m, { ...ctx, records: [] });
  const lines = reportLines(m, 'weekly_report', ev, ctx.now);
  assert.equal(lines.length, 1);
  assert.ok(!lines[0]!.includes('{$'), lines[0]);
  // week_change is a delta: it reads as a percent. 100 last week, 88 this week → -12%.
  const lastWeek = Array.from({ length: 100 }, (_, i) => ({ id: `l${i}`, collection: 'cigarette', occurred_at: '2026-10-14T15:00:00Z', created_at: '2026-10-14T15:00:00Z', data: {} }));
  const thisWeek = Array.from({ length: 88 }, (_, i) => ({ id: `t${i}`, collection: 'cigarette', occurred_at: '2026-10-20T15:00:00Z', created_at: '2026-10-20T15:00:00Z', data: {} }));
  const withData = createEvaluator(m, { ...ctx, records: [...lastWeek, ...thisWeek] });
  assert.equal(reportLines(m, 'weekly_report', withData, ctx.now)[0], 'Cigarettes: 88 this week (-12% vs last week)');
  assert.deepEqual(reportLines(m, 'daily_report', ev, ctx.now), []);
});

test('Today apps follow the stored order, unplaced ones after, oldest first', () => {
  const app = (id: string, createdAt: string, order?: number) =>
    ({ id, createdAt, settings: order === undefined ? {} : { [TODAY_ORDER_KEY]: order } });
  const sorted = sortTodayApps([
    app('new', '2026-03-01'),
    app('b', '2026-01-02', 1),
    app('old', '2026-02-01'),
    app('a', '2026-01-05', 0),
  ]);
  assert.deepEqual(sorted.map(a => a.id), ['a', 'b', 'old', 'new']);
});

test('a reorder only rewrites the apps whose place changed', () => {
  const apps = [
    { id: 'a', settings: { [TODAY_ORDER_KEY]: 0 } },
    { id: 'b', settings: { [TODAY_ORDER_KEY]: 1 } },
    { id: 'c', settings: {} },
  ];
  assert.deepEqual(todayOrderChanges(['a', 'c', 'b'], apps), [{ id: 'c', order: 1 }, { id: 'b', order: 2 }]);
  assert.deepEqual(todayOrderChanges(['a', 'b'], apps), []);
});

const placed = (id: string, position: number | null, created_at = '2026-01-01T00:00:00.000Z') => ({
  id,
  created_at,
  data: position === null ? {} : { [POSITION_KEY]: position },
});

test('manual order: records never moved first, newest on top; then by position', () => {
  const rows = [placed('a', 2), placed('b', null, '2026-01-01T00:00:00.000Z'), placed('c', 1), placed('d', null, '2026-01-02T00:00:00.000Z')];
  assert.deepEqual(sortByPosition(rows).map((r) => r.id), ['d', 'b', 'c', 'a']);
  assert.equal(recordPosition({ data: { [POSITION_KEY]: 'x' } }), null);
});

test('a move between placed records changes only the moved one', () => {
  const list = [placed('a', 0), placed('b', 1), placed('c', 2)];
  assert.deepEqual(positionChanges(list, 'c', 1), [{ id: 'c', position: 0.5 }]);
  assert.deepEqual(positionChanges(list, 'a', 2), [{ id: 'a', position: 3 }]);
  assert.deepEqual(positionChanges(list, 'c', 0), [{ id: 'c', position: -1 }]);
  // From another column, into the middle of this one.
  assert.deepEqual(positionChanges(list, 'x', 1), [{ id: 'x', position: 0.5 }]);
  // Into an empty column.
  assert.deepEqual(positionChanges([], 'x', 0), [{ id: 'x', position: 0 }]);
});

test('records never placed, or no room left, renumber the list', () => {
  const list = [placed('n', null), placed('a', 0), placed('b', 1)];
  assert.deepEqual(positionChanges(list, 'b', 0), [{ id: 'b', position: 0 }, { id: 'n', position: 1 }, { id: 'a', position: 2 }]);
  const tight = [placed('a', 0), placed('b', 1e-7), placed('c', 1)];
  assert.deepEqual(positionChanges(tight, 'c', 1), [{ id: 'c', position: 1 }, { id: 'b', position: 2 }]);
});

test('a drop lands where the pointer is: over a card, between cards, or below them all', () => {
  const middles = [10, 50, 90]; // three cards, 40px apart
  assert.equal(dropSlot(middles, 5), 0); // top half of the first
  assert.equal(dropSlot(middles, 30), 1); // in the gap after it
  assert.equal(dropSlot(middles, 60), 2); // bottom half of the second
  assert.equal(dropSlot(middles, 200), 3); // empty space below: the end, whatever was hovered before
  assert.equal(dropSlot([], 40), 0); // an empty column
});
