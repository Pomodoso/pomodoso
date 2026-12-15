import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { createEvaluator, type PluginRecord } from './compute.ts';
import { parsePluginFile, validatePluginData } from './parse.ts';
import { cascadeIds, matchingChoices, missingFields, recordFormState, recordTitle, refChoices, sortRecords, todayListSort } from './view.ts';

type Mutable = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- fixtures poke at arbitrary paths

const kanban = () => {
  const r = parsePluginFile(readFileSync(new URL('./examples/kanban.yaml', import.meta.url), 'utf8'));
  if (!r.ok) assert.fail(JSON.stringify(r.issues));
  return r.manifest;
};
const messages = (m: unknown) => {
  const r = validatePluginData(m);
  return r.ok ? '' : r.issues.map((i) => `${i.path}: ${i.message}`).join('\n');
};
const variant = (change: (m: Mutable) => void) => {
  const m = structuredClone(kanban()) as Mutable;
  change(m);
  return messages(m);
};
const board = (m: Mutable) => m.views.find((v: Mutable) => v.id === 'kanban');

test('$record only works in a record screen', () => {
  assert.match(variant((m) => { m.views[0].blocks.push({ type: 'text', text: '{$record.title}' }); }), /\$record only works in a record's screen/);
  assert.match(variant((m) => { m.computed = { ...m.computed, mine: { count: 'card', where: { board: '$record' } } }; }), /\$record only works/);
  assert.match(variant((m) => { board(m).blocks.push({ type: 'text', text: '{$record.nope}' }); }), /unknown field in "board" "nope"/);
  assert.equal(variant((m) => { board(m).blocks.push({ type: 'text', text: 'About {$record.title}' }); }), '');
});

test('record screens and what opens them', () => {
  assert.match(variant((m) => { m.views[0].of = 'board'; }), /first view is the app's main screen/);
  assert.match(variant((m) => { board(m).of = 'nope'; }), /unknown collection "nope"/);
  assert.match(variant((m) => { m.views[0].blocks[1].opens = 'closed'; }), /"closed" isn't the screen of a "board" record/);
  assert.match(variant((m) => { m.views[0].blocks[1].opens = 'nowhere'; }), /unknown view "nowhere"/);
});

test('a ref points to an existing item collection', () => {
  const card = (m: Mutable) => m.collections[1].fields.find((f: Mutable) => f.key === 'board');
  assert.match(variant((m) => { card(m).where = { status: 'todo' }; }), /unknown field in "board" "status"/);
  assert.match(variant((m) => { m.collections[0].fields[0].where = {}; }), /only ref fields take where/);
  assert.equal(variant((m) => { delete card(m).where; }), '');
  assert.match(variant((m) => { card(m).collection = 'nope'; }), /unknown collection "nope"/);
  assert.match(variant((m) => { delete card(m).collection; }), /a ref field needs the collection/);
  assert.match(variant((m) => { m.collections[0].fields[0].collection = 'card'; }), /only ref fields take a collection/);
});

const at = '2026-03-01T10:00:00Z';
const records: PluginRecord[] = [
  { id: 'i1', collection: 'board', created_at: at, data: { title: 'Publish the app', state: 'open' } },
  { id: 'i2', collection: 'board', created_at: at, data: { title: 'Other', state: 'open' } },
  { id: 'c1', collection: 'card', created_at: at, data: { title: 'Screenshots', board: 'i1', status: 'doing' } },
  { id: 'c2', collection: 'card', created_at: at, data: { title: 'Store listing', board: 'i1', status: 'todo' } },
  { id: 'c3', collection: 'card', created_at: at, data: { title: 'Elsewhere', board: 'i2', status: 'todo' } },
];

test('ref pickers keep saved closed boards out of search and reject closed prefills', () => {
  const m = kanban();
  const card = m.collections.find(c => c.key === 'card')!;
  const index = card.fields.findIndex(f => f.key === 'board');
  const draft = records[2]!.data;
  for (const allClosed of [false, true]) {
    const rows = records.map(r => r.collection === 'board' && (allClosed || r.id === 'i1')
      ? { ...r, data: { ...r.data, state: 'closed' } } : r);
    const ev = createEvaluator(m, { today: '2026-03-01', now: at, timeZone: 'UTC', weekStart: 0, installedOn: '2026-01-01', records: rows });
    const form = (data: typeof draft, saved?: typeof draft) => recordFormState(card, data, saved, (f, id) => refChoices(m, ev, f, id));
    const fresh = form(draft);
    assert.equal(fresh.data.board, undefined);
    assert.deepEqual(missingFields(card, fresh.data).map(f => f.key), ['board']);
    const edit = form(draft, draft);
    assert.equal(edit.data.board, 'i1');
    const options = edit.options[index]!;
    assert.equal(options.find(o => o.value === 'i1')?.label, 'Publish the app');
    assert.deepEqual(matchingChoices(options, 'publish'), []);
    assert.deepEqual(matchingChoices(options, '').map(o => o.value), allClosed ? [] : ['i2']);
    assert.equal(form({ ...draft, board: 'i2' }, draft).data.board, allClosed ? undefined : 'i2');
    assert.equal(refChoices(m, ev, { ...card.fields[index]!, where: undefined }).length, 2);
  }
});

test('a record screen reads its record', () => {
  const m = kanban();
  const ev = createEvaluator(m, { today: '2026-03-01', now: at, timeZone: 'UTC', weekStart: 0, installedOn: '2026-01-01', records });
  const one = ev.forRecord('i1');
  assert.equal(one.value('$record'), 'i1');
  assert.equal(one.template('{$record.title}'), 'Publish the app');
  assert.deepEqual(one.records('card', { board: '$record' }).map((r) => r.id), ['c1', 'c2']);
  assert.equal(one.value({ count: 'card', where: { board: '$record', status: 'todo' } }), 1);
  assert.equal(ev.value('$record'), null);
  assert.equal(recordTitle(m, records[0]!), 'Publish the app');
});

test('deleting a record takes what belongs to it', () => {
  assert.deepEqual(cascadeIds(kanban(), records, 'i1').sort(), ['c1', 'c2', 'i1']);
  assert.deepEqual(cascadeIds(kanban(), records, 'c3'), ['c3']);
});

test('not_in keeps what is none of the values', () => {
  const ev = createEvaluator(kanban(), { today: '2026-03-01', now: at, timeZone: 'UTC', weekStart: 0, installedOn: '2026-01-01', records });
  assert.equal(ev.value({ count: 'card', where: { status: { not_in: ['done', 'doing'] } } }), 2);
  assert.equal(ev.forRecord('i1').value({ count: 'card', where: { board: '$record', status: { not_in: ['todo'] } } }), 1);
});

test("Today's list shows boards in the order the app's list does", () => {
  const m = kanban();
  // The widget's `where` is the Open list's filter: its manual order.
  assert.equal(todayListSort(m, 'board', { state: 'open' }), 'manual');
  // Closed boards: the Closed list's order (none given, newest first), not the Open one's.
  assert.equal(todayListSort(m, 'board', { state: 'closed' }), undefined);
  // No list shows cards (only a board block does): newest first.
  assert.equal(todayListSort(m, 'card'), undefined);
  const board = m.collections.find((c) => c.key === 'board')!;
  const row = (id: string, created_at: string, position?: number): PluginRecord => ({
    id, collection: 'board', created_at, updated_at: created_at,
    data: position === undefined ? { title: id } : { title: id, _position: position },
  });
  // Positions against creation order, so manual and newest-first differ.
  const rows = [row('a', '2026-01-01T00:00:00Z', 0), row('b', '2026-01-02T00:00:00Z', 1), row('c', '2026-01-03T00:00:00Z')];
  assert.deepEqual(sortRecords(board, rows, 'manual').map((r) => r.id), ['c', 'a', 'b']);
  assert.deepEqual(sortRecords(board, rows, undefined).map((r) => r.id), ['c', 'b', 'a']);
  assert.deepEqual(sortRecords(board, rows, { field: 'created_at' }).map((r) => r.id), ['a', 'b', 'c']);
});
