import { test } from 'node:test';
import assert from 'node:assert/strict';
import { weekOf } from './habit-week.ts';
import {
  calendarRange, createImportCache, dayLabel, moveCalendarRecords, workspaceSuccessor, dedupeMeetings, inheritedTrackMode, meetingDay, meetingEnded,
  planMeetingImport, recordSeenEvents, shownBySelection, trackModeChanges, zonedDayStart, type FetchedCalendar, type StoredMeeting,
} from './meeting-calendar.ts';

const row = (over: Partial<StoredMeeting> = {}): StoredMeeting => ({
  id: 'r1', workspaceId: 'w', googleEventId: 'e1', title: 'Standup', time: '2026-03-10T10:00:00-03:00',
  durationMinutes: 30, description: '', trackMode: 'off', logged: false, notes: '', projectId: null,
  calendarId: 'c', calendarName: 'Work', ...over,
});
const event = (id = 'e1', time = '2026-03-10T10:00:00-03:00', end = '2026-03-10T10:30:00-03:00') =>
  ({ id, summary: 'Standup', start: { dateTime: time }, end: { dateTime: end } });
const cal = (events: FetchedCalendar['events'], over: Partial<FetchedCalendar> = {}): FetchedCalendar =>
  ({ id: 'c', name: 'Work', events, failed: false, ...over });
const plan = (rows: StoredMeeting[], calendars: FetchedCalendar[]) =>
  planMeetingImport({ rows, calendars, from: '2026-03-09', to: '2026-03-16', timeZone: 'America/Argentina/Buenos_Aires' });

test('a day starts with its own offset across a clock change', () => {
  assert.deepEqual(calendarRange('2026-03-08', '2026-03-09', 'America/New_York'),
    { timeMin: '2026-03-08T05:00:00.000Z', timeMax: '2026-03-09T04:00:00.000Z' });
  assert.deepEqual(calendarRange('2026-10-19', '2026-10-26', 'Europe/Madrid'),
    { timeMin: '2026-10-18T22:00:00.000Z', timeMax: '2026-10-25T23:00:00.000Z' });
});

test('day starts on both sides of UTC, and where midnight is skipped', () => {
  assert.equal(zonedDayStart('2026-01-15', 'Pacific/Auckland').toISOString(), '2026-01-14T11:00:00.000Z');
  assert.equal(zonedDayStart('2026-01-15', 'Pacific/Honolulu').toISOString(), '2026-01-15T10:00:00.000Z');
  assert.equal(zonedDayStart('2026-01-15', 'Asia/Kolkata').toISOString(), '2026-01-14T18:30:00.000Z');
  // Chile's clocks jump from 24:00 to 01:00: the day starts at 01:00.
  assert.equal(zonedDayStart('2026-09-06', 'America/Santiago').toISOString(), '2026-09-06T04:00:00.000Z');
});

test('the day of a meeting is the one in the given zone; all-day keeps its date', () => {
  assert.equal(meetingDay('2026-03-10T23:30:00-03:00', 'Europe/Madrid'), '2026-03-11');
  assert.equal(meetingDay('2026-03-11T02:30:00Z', 'America/New_York'), '2026-03-10');
  assert.equal(meetingDay('2026-03-10', 'America/New_York'), '2026-03-10');
  assert.equal(meetingDay('2026-03-10', 'Pacific/Auckland'), '2026-03-10');
  assert.equal(dayLabel('2026-01-15'), 'Thursday, January 15');
});

test('an all-day event ends once its last day has passed', () => {
  const m = { time: '2026-03-10', durationMinutes: 2880 };
  assert.equal(meetingEnded(m, new Date('2026-03-11T23:00:00Z'), 'UTC'), false);
  assert.equal(meetingEnded(m, new Date('2026-03-12T00:00:00Z'), 'UTC'), true);
});

test('the week follows week_start', () => {
  assert.equal(weekOf('2026-01-15', 0)[0], '2026-01-12');
  assert.equal(weekOf('2026-01-15', 6)[0], '2026-01-11');
  assert.equal(weekOf('2026-01-15', 6)[6], '2026-01-17');
});

test('an unchanged event writes nothing, also after sync rewrote its offset', () => {
  assert.deepEqual(plan([row()], [cal([event()])]), { inserts: [], updates: [], deletes: [] });
  assert.deepEqual(plan([row({ time: '2026-03-10T13:00:00Z', description: null })], [cal([event()])]).updates, []);
});

test('a changed, revived or new event is written', () => {
  assert.equal(plan([row({ title: 'Old' })], [cal([event()])]).updates.length, 1);
  assert.equal(plan([row({ durationMinutes: 45 })], [cal([event()])]).updates.length, 1);
  assert.equal(plan([row({ deletedAt: 'x' })], [cal([event()])]).updates.length, 1);
  assert.equal(plan([], [cal([event()])]).inserts.length, 1);
  // The same event in two calendars is one meeting.
  assert.equal(plan([], [cal([event()]), cal([event()], { id: 'd' })]).inserts.length, 1);
});

test('an unresolved calendar name is not a change', () => {
  assert.deepEqual(plan([row()], [cal([event()], { name: undefined })]).updates, []);
});

test('duplicates from two devices are all updated, none added', () => {
  const p = plan([row({ title: 'Old' }), row({ id: 'r2', title: 'Old' })], [cal([event()])]);
  assert.deepEqual(p.updates.map(u => u.id), ['r1', 'r2']);
  assert.equal(p.inserts.length, 0);
});

test('only missing, untouched rows of the range are deleted', () => {
  const rows = [
    row({ id: 'gone' }),
    row({ id: 'logged', googleEventId: 'e2', logged: true }),
    row({ id: 'timed', googleEventId: 'e3', loggedMinutes: 5 }),
    row({ id: 'noted', googleEventId: 'e4', notes: 'n' }),
    row({ id: 'filed', googleEventId: 'e5', projectId: 'p' }),
    row({ id: 'before', googleEventId: 'e6', time: '2026-03-08T10:00:00-03:00' }),
    row({ id: 'after', googleEventId: 'e7', time: '2026-03-16' }),
    row({ id: 'manual', googleEventId: undefined }),
  ];
  assert.deepEqual(plan(rows, [cal([])]).deletes, ['gone']);
});

test('only a calendar asked for and answered can delete its rows', () => {
  const rows = [
    row({ id: 'failed' }),
    row({ id: 'ok', googleEventId: 'e2', calendarId: 'd' }),
    row({ id: 'unknown', googleEventId: 'e3', calendarId: undefined }),
    // Selected on another device, or deselected on this one.
    row({ id: 'elsewhere', googleEventId: 'e4', calendarId: 'z' }),
  ];
  assert.deepEqual(plan(rows, [cal([], { failed: true }), cal([], { id: 'd' })]).deletes, ['ok']);
});

test('a copy from another calendar may move a row, not rename or take it over', () => {
  const other = (time = '2026-03-10T10:00:00-03:00') => cal([{ ...event('e1', time), summary: 'busy' }], { id: 'd', name: 'Other' });
  assert.deepEqual(plan([row()], [other()]).updates, []);
  const moved = plan([row()], [other('2026-03-10T09:00:00-03:00')]).updates[0]!.fields;
  assert.deepEqual([moved.title, moved.calendarId, moved.calendarName], ['Standup', 'c', undefined]);
  // With its own calendar heard from and no longer holding it, it did move.
  assert.equal(plan([row()], [cal([]), other()]).updates[0]!.fields.calendarId, 'd');
  // With both holding it, the row's own copy wins whatever the order.
  assert.deepEqual(plan([row()], [other(), cal([event()])]).updates, []);
});

test('a new occurrence inherits from the latest earlier one, not a later one', () => {
  const rows = [
    row({ id: 'a', recurringEventId: 's', time: '2026-03-03T10:00:00Z', trackMode: 'always' }),
    row({ id: 'b', recurringEventId: 's', time: '2026-03-24T10:00:00Z', trackMode: 'off' }),
  ];
  assert.equal(inheritedTrackMode(rows, { recurringEventId: 's', time: '2026-03-10T10:00:00Z' }), 'always');
  assert.equal(inheritedTrackMode(rows, { recurringEventId: 's', time: '2026-03-01T10:00:00Z' }), 'off');
  const week = [event('s_2', '2026-03-12T10:00:00Z', '2026-03-12T11:00:00Z'), event('s_1', '2026-03-10T10:00:00Z', '2026-03-10T11:00:00Z')]
    .map(e => ({ ...e, recurringEventId: 's' }));
  assert.deepEqual(plan(rows, [cal(week)]).inserts.map(i => i.trackMode), ['always', 'always']);
  const once = row({ id: 'o', recurringEventId: 's', time: '2026-03-05T10:00:00Z', trackMode: 'once' });
  assert.equal(inheritedTrackMode([...rows, once], { recurringEventId: 's', time: '2026-03-10T10:00:00Z' }), 'always');
});

test('setting and removing "always" reaches later occurrences except "once"', () => {
  const at = (id: string, day: number, trackMode: StoredMeeting['trackMode'], over: Partial<StoredMeeting> = {}) =>
    row({ id, googleEventId: id, recurringEventId: 's', time: `2026-03-${String(day).padStart(2, '0')}T10:00:00Z`, trackMode, ...over });
  const rows = [at('past', 3, 'off'), at('me', 10, 'once'), at('next', 17, 'off'), at('mine', 24, 'once'), at('other', 24, 'off', { workspaceId: 'x' })];
  assert.deepEqual(trackModeChanges(rows, rows[1]!, 'always'), [{ id: 'me', trackMode: 'always' }, { id: 'next', trackMode: 'always' }]);
  const on = [at('me', 10, 'always'), at('next', 17, 'always'), at('mine', 24, 'once')];
  assert.deepEqual(trackModeChanges(on, on[0]!, 'off'), [{ id: 'me', trackMode: 'off' }, { id: 'next', trackMode: 'off' }]);
  assert.deepEqual(trackModeChanges(on, on[0]!, 'once'), [{ id: 'me', trackMode: 'once' }, { id: 'next', trackMode: 'off' }]);
  // Off → once says nothing about the series.
  assert.deepEqual(trackModeChanges(rows, rows[0]!, 'once'), [{ id: 'past', trackMode: 'once' }]);
});

test('after leaving "always" no earlier occurrence passes it on', () => {
  const at = (id: string, day: number, trackMode: StoredMeeting['trackMode']) =>
    row({ id, googleEventId: id, recurringEventId: 's', time: `2026-03-${String(day).padStart(2, '0')}T10:00:00Z`, trackMode });
  const apply = (rows: StoredMeeting[], id: string, mode: StoredMeeting['trackMode']) => {
    const changes = trackModeChanges(rows, rows.find(r => r.id === id)!, mode);
    return rows.map(r => ({ ...r, trackMode: changes.find(c => c.id === r.id)?.trackMode ?? r.trackMode }));
  };
  const next = { recurringEventId: 's', time: '2026-03-31T10:00:00Z' };
  for (const later of [[], [at('later', 24, 'always')]]) {
    const rows = [at('old', 3, 'always'), at('me', 10, 'always'), ...later];
    // The detail screen goes straight to "once"; the badge cycles through "off".
    const direct = apply(rows, 'me', 'once');
    const cycled = apply(apply(rows, 'me', 'off'), 'me', 'once');
    for (const after of [direct, cycled]) {
      assert.deepEqual(after.map(r => r.trackMode), ['once', 'once', ...later.map(() => 'off')]);
      assert.equal(inheritedTrackMode(after, next), 'off');
    }
  }
});

test('one row per event and workspace, preferring the one in use', () => {
  const rows = [row({ id: 'a' }), row({ id: 'b', notes: 'n' }), row({ id: 'c', workspaceId: 'x' })];
  assert.deepEqual(dedupeMeetings(rows).map(r => r.id), ['b', 'c']);
});

test('a range is asked for once while fresh, again after a failure or a retry', async () => {
  let clock = 0;
  let calls = 0;
  const load = createImportCache(100, () => clock);
  const run = (result: 'done' | 'failed') => async () => { calls++; return result; };
  await Promise.all([load(() => 'k', run('failed')), load(() => 'k', run('failed'))]);
  assert.equal(calls, 1);
  await load(() => 'k', run('done'));
  await load(() => 'k', run('done'));
  assert.equal(calls, 2);
  await load(() => 'k', run('done'), { force: true });
  clock = 100;
  await load(() => 'k', run('done'));
  assert.equal(calls, 4);
});

test('a shared request is wanted while any of its callers is', async () => {
  const load = createImportCache(100);
  let calls = 0;
  const run = async (isWanted: () => boolean) => {
    calls++;
    await new Promise(r => setTimeout(r, 5));
    return isWanted() ? 'done' as const : 'dropped' as const;
  };
  // The first caller (say "All") moved on; the second (one workspace) hasn't.
  const results = await Promise.all([load(() => 'k', run, { isCurrent: () => false }), load(() => 'k', run, { isCurrent: () => true })]);
  assert.deepEqual(results, ['done', 'done']);
  assert.equal(calls, 1);
  assert.equal(await load(() => 'other', run, { isCurrent: () => false }), 'dropped');
});

test('a caller still waiting asks again when the answer was dropped', async () => {
  const load = createImportCache(100);
  let calls = 0;
  const run = async () => (++calls === 1 ? 'dropped' as const : 'done' as const);
  assert.equal(await load(() => 'k', run), 'done');
  assert.equal(calls, 2);
});

test('a deselected calendar hides only its untouched meetings, on this device', () => {
  const on = { w: { selectedCalendarIds: ['c'] } };
  const off = { w: { selectedCalendarIds: [] } };
  assert.equal(shownBySelection(row(), on), true);
  assert.equal(shownBySelection(row(), off), false);
  for (const used of [{ logged: true }, { loggedMinutes: 5 }, { notes: 'n' }, { projectId: 'p' }, { trackMode: 'once' as const }, { trackMode: 'always' as const }]) {
    assert.equal(shownBySelection(row(used), off), true);
  }
  // No connection here for that workspace, or no known calendar: shown.
  assert.equal(shownBySelection(row(), {}), true);
  assert.equal(shownBySelection(row({ workspaceId: 'x' }), off), true);
  assert.equal(shownBySelection(row({ calendarId: undefined }), off), true);
  assert.equal(shownBySelection(row({ googleEventId: undefined }), off), true);
});

test("a row filed under a deselected calendar is shown while a selected one returns its event", () => {
  const range = { from: '2026-03-09', to: '2026-03-16', timeZone: 'UTC' };
  const onlyD = { w: { selectedCalendarIds: ['d'] } };
  const d = cal([event()], { id: 'd' });
  assert.equal(shownBySelection(row(), onlyD), false);
  const seen = recordSeenEvents({}, { ...range, calendars: [d] });
  assert.deepEqual(seen, { e1: { day: '2026-03-10', calendarIds: ['d'] } });
  assert.equal(shownBySelection(row(), onlyD, { w: seen }), true);
  // Deselecting that one too hides it, without another import.
  assert.equal(shownBySelection(row(), { w: { selectedCalendarIds: ['z'] } }, { w: seen }), false);
  // A failed answer forgets nothing; an answer without the event does.
  assert.deepEqual(recordSeenEvents(seen, { ...range, calendars: [{ ...d, events: [], failed: true }] }), seen);
  assert.deepEqual(recordSeenEvents(seen, { ...range, calendars: [{ ...d, events: [] }] }), {});
});

test('switching calendars back and forth keeps what each returned', () => {
  const range = { from: '2026-03-09', to: '2026-03-16', timeZone: 'UTC' };
  const d = recordSeenEvents({}, { ...range, calendars: [cal([event()], { id: 'd' })] });
  const c = recordSeenEvents(d, { ...range, calendars: [cal([])] });
  // Back on d, its week is still cached: nothing asks again.
  assert.equal(shownBySelection(row(), { w: { selectedCalendarIds: ['d'] } }, { w: c }), true);
});

test("an old week survives the import of today", () => {
  const old = recordSeenEvents({}, { from: '2025-01-06', to: '2025-01-13', timeZone: 'UTC', calendars: [cal([event('old', '2025-01-07T10:00:00Z')])] });
  const after = recordSeenEvents(old, { from: '2026-03-10', to: '2026-03-11', timeZone: 'UTC', calendars: [cal([event()])] });
  assert.deepEqual(Object.keys(after).sort(), ['e1', 'old']);
});

test('over the bound the oldest days go, never what was just heard', () => {
  const seen = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`k${i}`, { day: i === 0 ? '2025-01-01' : '2026-01-01', calendarIds: ['c'] }]));
  const after = recordSeenEvents(seen, {
    from: '2024-01-01', to: '2024-01-08', timeZone: 'UTC', calendars: [cal([event('ancient', '2024-01-02T10:00:00Z')])],
  });
  assert.equal(Object.keys(after).length, 3000);
  assert.ok(after['ancient']);
  assert.equal(after['k0'], undefined);
});

const ws = (id: string, name: string, over: { createdAt?: string; deletedAt?: string } = {}) =>
  ({ id, name, createdAt: '2026-01-01T00:00:00Z', ...over });
const gone = { deletedAt: '2026-02-01T00:00:00Z' };

test('a merged workspace is succeeded by the living one of the same name with the smallest id', () => {
  const workspaces = [ws('c', 'Personal'), ws('b', ' personal '), ws('d', 'Personal', gone), ws('a', 'Work', gone)];
  assert.equal(workspaceSuccessor(workspaces, 'd'), 'b');
  assert.equal(workspaceSuccessor(workspaces, 'c'), null);
  // Deleted with no namesake, or unknown: nothing takes its records.
  assert.equal(workspaceSuccessor(workspaces, 'a'), null);
  assert.equal(workspaceSuccessor(workspaces, 'z'), null);
});

test('a workspace created again after the deletion is not a successor', () => {
  // Another offset is still the same instant.
  const recreated = ws('a', 'Work', { createdAt: '2026-02-01T00:01:01Z' });
  assert.equal(workspaceSuccessor([ws('d', 'Work', gone), recreated], 'd'), null);
  const then = ws('e', 'Work', { createdAt: '2026-01-31T21:00:00-03:00' });
  assert.equal(workspaceSuccessor([ws('d', 'Work', gone), recreated, then], 'd'), 'e');
});

test('a minute of clock difference does not reject a real merge', () => {
  const successor = (createdAt: string) => workspaceSuccessor([ws('d', 'Work', gone), ws('a', 'Work', { createdAt })], 'd');
  assert.equal(successor('2026-02-01T00:01:00Z'), 'a');
  assert.equal(successor('2026-02-01T00:01:00.001Z'), null);
});

test('a survivor renamed since the merge no longer matches', () => {
  assert.equal(workspaceSuccessor([ws('a', 'Home'), ws('d', 'Personal', gone)], 'd'), null);
});

test('calendar records follow a merged workspace, unless the destination has its own', () => {
  const records = { connections: { old: 'A' }, lists: { old: 'la', other: 'o' }, seen: {} };
  assert.deepEqual(moveCalendarRecords(records, 'connections', 'old', 'new'),
    { connections: { new: 'A' }, lists: { new: 'la', other: 'o' }, seen: {} });
  const both = { connections: { old: 'A', new: 'B' }, lists: { old: 'la' }, seen: { old: 's' } };
  assert.deepEqual(moveCalendarRecords(both, 'connections', 'old', 'new'), { connections: { new: 'B' }, lists: {}, seen: {} });
});
