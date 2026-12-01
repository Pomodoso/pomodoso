import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  challengeComplete,
  challengeDaysShown,
  challengeProgressLabel,
  challengeStreakLabel,
  achievementTier,
  BADGE_CHALLENGE_LENGTH,
  badgeKind,
  CHALLENGE_BADGE_KIND,
  challengeAwardId,
  challengeCanKeepGoing,
  challengeDaysOf,
  challengeEarnsBadge,
  challengeKeepGoing,
  challengeNeedsDecision,
  challengeProgress,
  challengeProjectedEnd,
  sameSchedule,
  challengeRecordCompletion,
  challengeSkipAllowance,
  challengeSkipsLeft,
  challengeStartOver,
  habitStreakLabel,
  nextAchievementTier,
  challengeRestartEndDate,
} from './challenge.ts';
import type { AchievementKind, ChallengeDay, ChallengeState } from './challenge.ts';

// ─── Type-level pin ───────────────────────────────────────────────────────────
//
// Checked by `tsc --noEmit`, not at runtime, and that is the point: the runtime
// assertions below compare values, so `CHALLENGE_BADGE_KIND` widening to
// `string` would keep every one of them passing while quietly draining the
// meaning out of AchievementKind everywhere it is used. Exact equality rather
// than `extends`, so a change in either direction is caught.
type Equals<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends (<T>() => T extends Y ? 1 : 2) ? true : false;

const KIND_IS_THE_LITERAL: Equals<typeof CHALLENGE_BADGE_KIND, 'challenge_21'> = true;
const ACHIEVEMENT_KIND_IS_THE_LITERAL: Equals<AchievementKind, 'challenge_21'> = true;
void KIND_IS_THE_LITERAL;
void ACHIEVEMENT_KIND_IS_THE_LITERAL;

test('a challenge completes on the day it reaches its length', () => {
  assert.equal(challengeComplete(20, 21), false);
  assert.equal(challengeComplete(21, 21), true);
});

test('the shown day count is capped at the challenge length', () => {
  // daysDone keeps climbing with the streak after the run is over; without the
  // cap a finished 21-day challenge reads "Day 34 of 21".
  assert.equal(challengeDaysShown(34, 21), 21);
  assert.equal(challengeDaysShown(5, 21), 5);
});

test('progress reads as a day count until it is complete', () => {
  assert.equal(challengeProgressLabel(0, 21), 'Day 0 of 21. One day at a time.');
  assert.equal(challengeProgressLabel(7, 21), 'Day 7 of 21. One day at a time.');
  assert.equal(challengeProgressLabel(21, 21), 'Completed! 21 of 21 days');
});

test('the streak line distinguishes "not started" from "running"', () => {
  assert.equal(challengeStreakLabel(0, 21), '0/21 days · no streak yet');
  assert.equal(challengeStreakLabel(1, 21), '1/21 days · streak alive');
});

test('the streak line caps at the length too', () => {
  assert.equal(challengeStreakLabel(34, 21), '21/21 days · streak alive');
});

test('a custom challenge length is respected throughout', () => {
  assert.equal(challengeProgressLabel(3, 7), 'Day 3 of 7. One day at a time.');
  assert.equal(challengeProgressLabel(7, 7), 'Completed! 7 of 7 days');
  assert.equal(challengeStreakLabel(9, 7), '7/7 days · streak alive');
});

test('the streak label reads as a count once there is one, and is empty before', () => {
  assert.equal(habitStreakLabel(0), '');
  assert.equal(habitStreakLabel(1), '🔥 1-day streak');
  assert.equal(habitStreakLabel(12), '🔥 12-day streak');
});

// ─── Challenge lifecycle ──────────────────────────────────────────────────────

const RUN = (over: Partial<ChallengeState> = {}): ChallengeState => ({
  lengthDays: 21, startedAt: '2026-09-01', completedAt: null, skippedDays: [], ...over,
});
const days = (spec: string, from = 1): ChallengeDay[] =>
  // "xx.x" — x done, . missed. Index maps to 2026-09-(from + i).
  [...spec].map((c, i) => ({
    date: `2026-09-${String(from + i).padStart(2, '0')}`,
    done: c === 'x',
  }));

test('progress counts done days and reports unforgiven misses', () => {
  const p = challengeProgress(RUN(), days('xx.xx'), '2026-09-06');
  assert.equal(p.daysDone, 4);
  assert.deepEqual(p.missedDays, ['2026-09-03']);
  assert.equal(challengeNeedsDecision(p), true);
});

test('today is never counted as missed — the day is not over', () => {
  const p = challengeProgress(RUN(), days('xx.'), '2026-09-03');
  assert.deepEqual(p.missedDays, []);
  assert.equal(challengeNeedsDecision(p), false);
});

test('a forgiven day stops counting as a miss but does not count as done', () => {
  const state = challengeKeepGoing(RUN(), ['2026-09-03']);
  const p = challengeProgress(state, days('xx.xx'), '2026-09-06');
  assert.deepEqual(p.missedDays, []);
  // Four done days out of 21: forgiving pushed the finish line out, it did not
  // award the day.
  assert.equal(p.daysDone, 4);
});

test('completion is permanent — a later rest day cannot revoke the trophy', () => {
  // The bug this whole model exists to prevent: a finished run whose streak
  // has since collapsed still reads as complete.
  const done = challengeRecordCompletion(RUN(), '2026-09-21');
  const p = challengeProgress(done, days('x'), '2026-10-01');
  assert.equal(p.complete, true);
  assert.equal(p.completedAt, '2026-09-21');
});

test('recording completion twice keeps the original date', () => {
  const first = challengeRecordCompletion(RUN(), '2026-09-21');
  assert.equal(challengeRecordCompletion(first, '2026-09-30').completedAt, '2026-09-21');
});

test('a completed run never asks for a decision', () => {
  const done = challengeRecordCompletion(RUN(), '2026-09-21');
  const p = challengeProgress(done, days('x.x'), '2026-10-01');
  assert.equal(challengeNeedsDecision(p), false);
});

// ─── The allowance: what happens on the second missed day ────────────────────

test('the allowance is about one skip per week, and never zero', () => {
  assert.equal(challengeSkipAllowance(21), 3);
  assert.equal(challengeSkipAllowance(7), 1);
  assert.equal(challengeSkipAllowance(30), 4);
  assert.equal(challengeSkipAllowance(3), 1);
});

test('a second missed day can still be forgiven, and is counted', () => {
  let state = challengeKeepGoing(RUN(), ['2026-09-03']);
  assert.equal(challengeSkipsLeft(state), 2);
  state = challengeKeepGoing(state, ['2026-09-10']);
  assert.equal(challengeSkipsLeft(state), 1);
  assert.deepEqual(state.skippedDays, ['2026-09-03', '2026-09-10']);
});

test('forgiveness runs out — the fourth miss on a 21-day run cannot be waved through', () => {
  let state = RUN();
  for (const d of ['2026-09-03', '2026-09-10', '2026-09-17']) state = challengeKeepGoing(state, [d]);
  assert.equal(challengeSkipsLeft(state), 0);
  assert.equal(challengeCanKeepGoing(state, ['2026-09-24']), false);
  // And the call refuses rather than overspending.
  assert.equal(challengeKeepGoing(state, ['2026-09-24']), state);
});

test('a multi-day break costs one skip per day', () => {
  const state = RUN();
  assert.equal(challengeCanKeepGoing(state, ['2026-09-03', '2026-09-04', '2026-09-05']), true);
  // Two days in a row is twice as expensive as one, with no special-casing.
  assert.equal(challengeCanKeepGoing(RUN({ lengthDays: 7 }), ['2026-09-03', '2026-09-04']), false);
});

test('starting over clears progress and returns the full allowance', () => {
  let state = challengeKeepGoing(RUN(), ['2026-09-03', '2026-09-10']);
  state = challengeStartOver(state, '2026-09-20');
  assert.equal(state.startedAt, '2026-09-20');
  assert.deepEqual(state.skippedDays, []);
  assert.equal(state.completedAt, null);
  assert.equal(challengeSkipsLeft(state), 3);
});

test('starting over after completing clears the completion', () => {
  const done = challengeRecordCompletion(RUN(), '2026-09-21');
  assert.equal(challengeStartOver(done, '2026-09-22').completedAt, null);
});

// ─── Badge eligibility ────────────────────────────────────────────────────────

test('only a 21-day run earns a badge', () => {
  assert.equal(challengeEarnsBadge(RUN({ lengthDays: 21 })), true);
  assert.equal(challengeEarnsBadge(RUN({ lengthDays: 7 })), false);
  assert.equal(challengeEarnsBadge(RUN({ lengthDays: 30 })), false);
  // Nothing stops a 3-day challenge existing; it just can't be farmed for badges.
  assert.equal(challengeEarnsBadge(RUN({ lengthDays: 3 })), false);
});

test('spending a single skip forfeits the badge', () => {
  const kept = challengeKeepGoing(RUN(), ['2026-09-03']);
  assert.equal(kept.skippedDays.length, 1);
  assert.equal(challengeEarnsBadge(kept), false);
});

test('starting over puts the badge back in play', () => {
  const kept = challengeKeepGoing(RUN(), ['2026-09-03']);
  assert.equal(challengeEarnsBadge(challengeStartOver(kept, '2026-09-10')), true);
});

// ─── Tiers ────────────────────────────────────────────────────────────────────

test('tiers step up at 1, 3, 5 and 10', () => {
  assert.equal(achievementTier(0), null);
  assert.equal(achievementTier(1), 'bronze');
  assert.equal(achievementTier(2), 'bronze');
  assert.equal(achievementTier(3), 'silver');
  assert.equal(achievementTier(4), 'silver');
  assert.equal(achievementTier(5), 'gold');
  assert.equal(achievementTier(9), 'gold');
  assert.equal(achievementTier(10), 'platinum');
  assert.equal(achievementTier(99), 'platinum');
});

test('the next tier counts down toward the threshold', () => {
  assert.deepEqual(nextAchievementTier(0), { tier: 'bronze', remaining: 1 });
  assert.deepEqual(nextAchievementTier(1), { tier: 'silver', remaining: 2 });
  assert.deepEqual(nextAchievementTier(4), { tier: 'gold', remaining: 1 });
  assert.deepEqual(nextAchievementTier(9), { tier: 'platinum', remaining: 1 });
  // Nothing above platinum to chase.
  assert.equal(nextAchievementTier(10), null);
});

// ─── challengeDaysOf ──────────────────────────────────────────────────────────

test('the run covers every scheduled day from its start through today', () => {
  const done = new Set(['2026-09-01', '2026-09-03']);
  const out = challengeDaysOf('2026-09-01', '2026-09-03', () => true, d => done.has(d));
  assert.deepEqual(out, [
    { date: '2026-09-01', done: true },
    { date: '2026-09-02', done: false },
    { date: '2026-09-03', done: true },
  ]);
});

test('unscheduled days are not part of the run at all', () => {
  // Only the 1st and 3rd are scheduled; the 2nd is not a miss, it is not a day.
  const scheduled = new Set(['2026-09-01', '2026-09-03']);
  const out = challengeDaysOf('2026-09-01', '2026-09-03', d => scheduled.has(d), () => true);
  assert.deepEqual(out.map(d => d.date), ['2026-09-01', '2026-09-03']);
});

test('a start date in the future yields nothing rather than walking backwards', () => {
  assert.deepEqual(challengeDaysOf('2026-09-10', '2026-09-01', () => true, () => true), []);
});

test('challengeDaysOf feeds challengeProgress end to end', () => {
  const done = new Set(['2026-09-01', '2026-09-02', '2026-09-04']);
  const out = challengeDaysOf('2026-09-01', '2026-09-05', () => true, d => done.has(d));
  const p = challengeProgress(RUN({ startedAt: '2026-09-01' }), out, '2026-09-05');
  assert.equal(p.daysDone, 3);
  assert.deepEqual(p.missedDays, ['2026-09-03']);
});

test('an unresolved miss blocks completion even at full count', () => {
  // A run that broke on day 8 and kept being logged must not sail past 21,
  // skip the decision, and earn a badge with skippedDays still empty.
  const spec = 'x'.repeat(10) + '.' + 'x'.repeat(15); // 25 done, one unforgiven miss
  const p = challengeProgress(RUN({ startedAt: '2026-09-01' }), days(spec), '2026-10-01');
  assert.equal(p.daysDone, 25);
  assert.equal(p.missedDays.length, 1);
  assert.equal(p.complete, false);
  assert.equal(challengeNeedsDecision(p), true);
});

test('resolving the miss then lets it complete', () => {
  const spec = 'x'.repeat(10) + '.' + 'x'.repeat(15);
  const state = challengeKeepGoing(RUN({ startedAt: '2026-09-01' }), ['2026-09-11']);
  const p = challengeProgress(state, days(spec), '2026-10-01');
  assert.equal(p.complete, true);
  // ...but the skip it cost means no badge.
  assert.equal(challengeEarnsBadge(state), false);
});

// ─── challengeAwardId ─────────────────────────────────────────────────────────

test('the award id is stable for a run, so a race cannot mint two medals', () => {
  const a = challengeAwardId('11111111-2222-3333-4444-555555555555', '2026-09-01');
  const b = challengeAwardId('11111111-2222-3333-4444-555555555555', '2026-09-01');
  assert.equal(a, b);
});

test('a different run of the same habit gets a different award', () => {
  const habit = '11111111-2222-3333-4444-555555555555';
  assert.notEqual(challengeAwardId(habit, '2026-09-01'), challengeAwardId(habit, '2026-10-01'));
});

test('different habits on the same day get different awards', () => {
  assert.notEqual(
    challengeAwardId('11111111-2222-3333-4444-555555555555', '2026-09-01'),
    challengeAwardId('99999999-8888-7777-6666-555555555555', '2026-09-01'),
  );
});

test('the award id is a syntactically valid uuid', () => {
  const id = challengeAwardId('11111111-2222-3333-4444-555555555555', '2026-09-01');
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('award ids do not collide across a spread of runs', () => {
  const ids = new Set<string>();
  for (let h = 0; h < 40; h++) {
    for (let d = 1; d <= 28; d++) {
      ids.add(challengeAwardId(`habit-${h}-aaaa-bbbb-cccc-dddddddddddd`, `2026-09-${String(d).padStart(2, '0')}`));
    }
  }
  assert.equal(ids.size, 40 * 28);
});

// ─── Schedules ────────────────────────────────────────────────────────────────

test('an empty schedule and a full week mean the same thing', () => {
  // Empty is how "every day" is stored, so toggling the last day off and back
  // on must not read as a change and restart a live run.
  assert.equal(sameSchedule([], [0,1,2,3,4,5,6]), true);
  assert.equal(sameSchedule([0,1,2,3,4,5,6], []), true);
  assert.equal(sameSchedule([], []), true);
});

test('order does not make a schedule different', () => {
  assert.equal(sameSchedule([4,0,2], [0,2,4]), true);
});

test('adding or dropping a day is a different schedule', () => {
  assert.equal(sameSchedule([0,1,2,3,4], [0,1,2,3,4,5]), false);
  assert.equal(sameSchedule([0,1,2,3,4], [0,1,2,3]), false);
  // Weekdays are not every day, however the other side is spelled.
  assert.equal(sameSchedule([0,1,2,3,4], []), false);
});

// ─── Projected end ────────────────────────────────────────────────────────────

// Monday-to-Friday. 2026-09-21 is a Monday.
const WEEKDAYS = (date: string) => {
  const dow = new Date(date + 'T12:00:00').getDay();
  return dow >= 1 && dow <= 5;
};
const EVERY_DAY = () => true;

test('a daily habit finishes on the day the count says', () => {
  assert.equal(challengeProjectedEnd('2026-09-21', 21, EVERY_DAY), '2026-10-11');
});

test('a weekday habit takes four weeks and a day to reach 21', () => {
  // The whole point of the function: "21 days" is 21 *scheduled* days, so a
  // Monday-to-Friday habit spends twenty-nine days of calendar getting there.
  const end = challengeProjectedEnd('2026-09-21', 21, WEEKDAYS);
  assert.equal(end, '2026-10-19');
  assert.equal(new Date(end + 'T12:00:00').getDay(), 1); // lands on a Monday
});

test('a spent skip pushes the finish out by a scheduled day', () => {
  // A forgiven day never counts toward the total, so "keep going" really does
  // move the end date. A projection that ignored it would go stale the first
  // time anyone used the button.
  assert.equal(challengeProjectedEnd('2026-09-21', 21, EVERY_DAY, 1), '2026-10-12');
  // Across a weekend boundary it moves by a scheduled day, not a calendar one:
  // day 21 is a Monday, so one more lands on the Tuesday.
  assert.equal(challengeProjectedEnd('2026-09-21', 21, WEEKDAYS, 1), '2026-10-20');
});

test('a one-day challenge ends the day it starts', () => {
  assert.equal(challengeProjectedEnd('2026-09-21', 1, EVERY_DAY), '2026-09-21');
});

test('a start date off-schedule does not count itself', () => {
  // 2026-09-19 is a Saturday: the run begins on the Monday that follows.
  assert.equal(challengeProjectedEnd('2026-09-19', 1, WEEKDAYS), '2026-09-21');
});

test('a schedule with no days at all terminates instead of hanging', () => {
  assert.equal(challengeProjectedEnd('2026-09-21', 21, () => false), null);
});

test('a non-positive length has no end', () => {
  assert.equal(challengeProjectedEnd('2026-09-21', 0, EVERY_DAY), null);
});

// ─── Badge kinds ──────────────────────────────────────────────────────────────

test('the badge kind is the wire string, derived from the length', () => {
  // Pinned deliberately. The kind is what's written to every client's database
  // and pushed to the server, so it is a wire format: rows already earned say
  // `challenge_21` forever. Deriving it keeps the name honest if the length
  // ever changes, and this asserts the derivation still produces exactly the
  // string those rows use.
  assert.equal(CHALLENGE_BADGE_KIND, 'challenge_21');
  assert.equal(CHALLENGE_BADGE_KIND, `challenge_${BADGE_CHALLENGE_LENGTH}`);
  assert.equal(badgeKind(CHALLENGE_BADGE_KIND).noun, 'challenger');
});

test('the challenge badge describes itself in terms of its length', () => {
  assert.equal(badgeKind('challenge_21').noun, 'challenger');
  assert.equal(badgeKind('challenge_21').describe(1), '1 × 21-day challenge completed');
  assert.equal(badgeKind('challenge_21').describe(4), '4 × 21-day challenges completed');
});

test('an unknown kind gets a usable stand-in rather than nothing', () => {
  // A medal earned by a newer client must not be invisible on an older surface.
  const meta = badgeKind('pomodoro_1000');
  assert.equal(meta.noun, 'pomodoro_1000');
  assert.equal(meta.describe(3), '3 earned');
});

test('a kind named after an inherited object property still falls back', () => {
  // `kind` is unrestricted text off the wire. A plain-object registry would
  // answer these with Object.prototype members — truthy, so the fallback never
  // fires — and the caller would then invoke .describe on something without
  // one, crashing the achievements view on every device.
  for (const hostile of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
    const meta = badgeKind(hostile);
    assert.equal(meta.noun, hostile, `noun for ${hostile}`);
    assert.equal(typeof meta.describe, 'function', `describe for ${hostile}`);
    assert.equal(meta.describe(2), '2 earned');
  }
});

test('a restart drops an end date the new run cannot reach', () => {
  const everyDay = () => true;
  // Closed already: ended before the restart.
  assert.equal(challengeRestartEndDate('2026-11-20', '2026-11-27', 21, everyDay), null);
  // Open, but too soon for 21 days.
  assert.equal(challengeRestartEndDate('2026-12-01', '2026-11-27', 21, everyDay), null);
  // Room for the run: kept.
  assert.equal(challengeRestartEndDate('2026-12-31', '2026-11-27', 21, everyDay), '2026-12-31');
  assert.equal(challengeRestartEndDate(null, '2026-11-27', 21, everyDay), null);
});
