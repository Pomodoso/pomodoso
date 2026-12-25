// Today's progress, as both clients show it above the task list: how much of
// what is planned for today is done.

/** Up to this many counted tasks the bar has one segment each; past it, it's continuous. */
export const VELOCITY_MAX_SEGMENTS = 12;

export interface TodayVelocity {
  done: number;
  total: number;
  /** 0 to 100. Only 100 when everything counted is done. */
  percent: number;
}

/**
 * `tasks` is the Priorities and Today lists as the client shows them (already
 * scoped to the workspace, with earlier days' resolved tasks rolled off), by
 * base status. `occurrences` is the Recurring today rows: an occurrence is
 * resolved on its own, whatever its series' status says.
 *
 * Cancelled work counts on neither side. A task listed twice counts once.
 * null when there is nothing to count.
 */
export function todayVelocity(
  tasks: readonly { id: string; status: string }[],
  occurrences: readonly { id: string; occurrence: string; resolved: 'done' | 'cancelled' | null }[],
): TodayVelocity | null {
  const series = new Set(occurrences.map(o => o.id));
  const counted = new Map<string, boolean>();
  for (const t of tasks) {
    if (t.status !== 'cancelled' && !series.has(t.id)) counted.set(t.id, t.status === 'done');
  }
  for (const o of occurrences) {
    if (o.resolved !== 'cancelled') counted.set(`${o.id}:${o.occurrence}`, o.resolved === 'done');
  }
  const total = counted.size;
  if (total === 0) return null;
  const done = [...counted.values()].filter(Boolean).length;
  const percent = done === total ? 100 : Math.min(99, Math.round((done / total) * 100));
  return { done, total, percent };
}

/** The text under the number, also what a screen reader hears. */
export function todayVelocityLabel({ done, total }: TodayVelocity): string {
  return done === total ? `All ${total} completed` : `${done} of ${total} completed`;
}
