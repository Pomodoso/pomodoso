/** An account's agent changes today. `limit` is null when the plan has no
 *  daily cap. `resets_at` is the end of the current window (ISO); it is the
 *  account's local midnight unless the timezone changed since it opened. */
export interface AgentUsage {
  used: number;
  limit: number | null;
  resets_at: string;
  timezone: string;
}

/** At or below this many changes left, the agent is told to warn the user. */
export const AGENT_USAGE_LOW = 3;

export function agentUsageRemaining(usage: AgentUsage): number | null {
  return usage.limit === null ? null : Math.max(0, usage.limit - usage.used);
}

export function agentUsageReached(usage: AgentUsage): boolean {
  return usage.limit !== null && usage.used >= usage.limit;
}

/** "midnight", or the wall-clock time in `timezone` when the window was
 *  opened under another zone (e.g. "01:00 on 2026-12-13"). */
export function agentResetTime(usage: AgentUsage): string {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: usage.timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).formatToParts(new Date(usage.resets_at)).map(part => [part.type, part.value]));
    const { hour, minute, year, month, day } = parts;
    // Some engines (Hermes on iOS) return one literal part instead of throwing.
    if (![hour, minute, year, month, day].every(value => typeof value === 'string' && /^\d+$/.test(value))) return 'midnight';
    if (hour === '00' && minute === '00') return 'midnight';
    return `${hour}:${minute} on ${year}-${month}-${day}`;
  } catch {
    return 'midnight';
  }
}

const changes = (n: number) => `${n} Pomodoso agent change${n === 1 ? '' : 's'}`;

/** What the agent reads instead of a bare `agent_daily_limit` code. Reports
 *  and App values are metered like changes, so they stop too. */
export function agentLimitMessage(usage: AgentUsage): string {
  if (usage.limit === 0) return 'This Pomodoso account has no agent changes available. Ordinary reads still work.';
  return `You've used today's ${changes(usage.limit ?? usage.used)}. They renew at ${agentResetTime(usage)} (${usage.timezone}). `
    + 'Ordinary reads still work; changes, reports and App values resume then. Pro is unlimited.';
}

/** A line for the agent to pass on before the user runs out; undefined otherwise. */
export function agentUsageNotice(usage: AgentUsage): string | undefined {
  const left = agentUsageRemaining(usage);
  if (left === null || left > AGENT_USAGE_LOW) return undefined;
  if (left === 0) return agentLimitMessage(usage);
  return `Tell the user: ${changes(left)} left today (${left === 1 ? 'it renews' : 'they renew'} at ${agentResetTime(usage)}, ${usage.timezone}). Pro is unlimited.`;
}

export interface AgentUsageSummary {
  /** e.g. "Today: 12 / 20 changes · renews at midnight", or "Unlimited". */
  label: string;
  /** 0–1 for the bar; null when there's no cap. */
  fraction: number | null;
  reached: boolean;
}

export function agentUsageSummary(usage: AgentUsage): AgentUsageSummary {
  if (usage.limit === null) return { label: 'Unlimited', fraction: null, reached: false };
  const reached = agentUsageReached(usage);
  return {
    label: `Today: ${Math.min(usage.used, usage.limit)} / ${usage.limit} changes · renews at ${agentResetTime(usage)}`,
    fraction: usage.limit > 0 ? Math.min(1, usage.used / usage.limit) : 1,
    reached,
  };
}

/** Reports and App values count as changes, so they pause too. */
export const AGENT_LIMIT_REACHED_TEXT = 'Daily limit reached. Your agents can still read; changes, reports and App values resume when it renews.';

/** Narrow an unknown API value (a 429 body's `usage`, a tool receipt). */
export function parseAgentUsage(value: unknown): AgentUsage | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  const count = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 0;
  if (!count(v.used) || !(v.limit === null || count(v.limit))) return undefined;
  if (typeof v.resets_at !== 'string' || Number.isNaN(Date.parse(v.resets_at))) return undefined;
  if (typeof v.timezone !== 'string' || !/^[A-Za-z0-9_+\-/]{1,64}$/.test(v.timezone)) return undefined;
  return { used: v.used as number, limit: v.limit as number | null, resets_at: v.resets_at, timezone: v.timezone };
}
