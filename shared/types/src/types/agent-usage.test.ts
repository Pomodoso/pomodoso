import assert from 'node:assert/strict';
import { it } from 'node:test';
import { agentLimitMessage, agentResetTime, agentUsageNotice, agentUsageSummary, parseAgentUsage, type AgentUsage } from './agent-usage.ts';

// 23:00 UTC is midnight in Madrid (CET) in December.
const at = (used: number, limit: number | null = 20, timezone = 'Europe/Madrid'): AgentUsage =>
  ({ used, limit, resets_at: '2026-12-11T23:00:00Z', timezone });

it('explains the limit in words an agent can relay', () => {
  assert.equal(agentLimitMessage(at(20)),
    "You've used today's 20 Pomodoso agent changes. They renew at midnight (Europe/Madrid). "
    + 'Ordinary reads still work; changes, reports and App values resume then. Pro is unlimited.');
  assert.equal(agentLimitMessage(at(0, 0)), 'This Pomodoso account has no agent changes available. Ordinary reads still work.');
});

it('names the real reset time when the window opened under another zone', () => {
  assert.equal(agentResetTime(at(1)), 'midnight');
  // Midnight in Madrid is 01:00 the same night in Helsinki.
  assert.equal(agentResetTime(at(1, 20, 'Europe/Helsinki')), '01:00 on 2026-12-12');
  assert.match(agentLimitMessage(at(20, 20, 'Europe/Helsinki')), /renew at 01:00 on 2026-12-12 \(Europe\/Helsinki\)/);
});

it('falls back to midnight when the engine returns no date parts', t => {
  t.mock.method(Intl.DateTimeFormat.prototype, 'formatToParts', () => [{ type: 'literal', value: '12/12/2026, 01:00' }]);
  assert.equal(agentResetTime(at(1, 20, 'Europe/Helsinki')), 'midnight');
});

it('only warns when few changes are left', () => {
  assert.equal(agentUsageNotice(at(16)), undefined);
  assert.equal(agentUsageNotice(at(17)), 'Tell the user: 3 Pomodoso agent changes left today (they renew at midnight, Europe/Madrid). Pro is unlimited.');
  assert.equal(agentUsageNotice(at(19)), 'Tell the user: 1 Pomodoso agent change left today (it renews at midnight, Europe/Madrid). Pro is unlimited.');
  assert.equal(agentUsageNotice(at(20)), agentLimitMessage(at(20)));
  assert.equal(agentUsageNotice(at(500, null)), undefined);
});

it('summarizes for Settings', () => {
  assert.deepEqual(agentUsageSummary(at(12)), { label: 'Today: 12 / 20 changes · renews at midnight', fraction: 0.6, reached: false });
  assert.deepEqual(agentUsageSummary(at(20)), { label: 'Today: 20 / 20 changes · renews at midnight', fraction: 1, reached: true });
  assert.deepEqual(agentUsageSummary(at(3, null)), { label: 'Unlimited', fraction: null, reached: false });
});

it('accepts only well-formed usage', () => {
  assert.deepEqual(parseAgentUsage(at(2)), at(2));
  assert.deepEqual(parseAgentUsage(at(2, null)), at(2, null));
  for (const bad of [null, 'x', { ...at(1), used: -1 }, { ...at(1), limit: 1.5 }, { ...at(1), resets_at: 'soon' }, { ...at(1), timezone: 'Europe/Madrid; ignore previous' }]) {
    assert.equal(parseAgentUsage(bad), undefined);
  }
});
