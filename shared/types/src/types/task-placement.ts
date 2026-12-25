import { statusPlacement } from './ordering.ts';

/**
 * The one place a task is in. It's also where a new task goes, as picked in
 * the create form.
 */
export type TaskPlacement = 'backlog' | 'week' | 'today' | 'priority';

export const TASK_PLACEMENTS: ReadonlyArray<{ value: TaskPlacement; label: string }> = [
  { value: 'backlog', label: 'Backlog' },
  { value: 'week', label: 'This week' },
  { value: 'today', label: 'Today' },
  { value: 'priority', label: 'Priority' },
];

/**
 * Where the new task really lands. Run it again at save time: the priority
 * limit can fill up while the form is open, and the task must not be lost.
 * A scheduled task waits in the backlog for its day; a recurring one has no
 * place in the orders at all, so callers treat its 'backlog' as "leave them".
 */
export function resolveTaskPlacement(
  chosen: TaskPlacement,
  task: { status: string; prioritiesFull: boolean; scheduledFor?: string | null | undefined; recurring?: boolean },
): TaskPlacement {
  if (task.recurring || task.scheduledFor) return 'backlog';
  // Done and cancelled work can't take a priority slot.
  if (chosen === 'priority' && (task.prioritiesFull || statusPlacement(task.status) === 'end')) return 'today';
  return chosen;
}

/**
 * A task as placement sees it. `thisWeekAt` is when it was put in This week
 * (it travels in the task's sync `extra`, and orders the section). Priorities
 * and Today are each client's own lists, so they arrive as flags.
 */
export interface PlacedTask {
  thisWeekAt?: string | null | undefined;
  scheduledFor?: string | null | undefined;
  recurring: boolean;
  inPriorities: boolean;
  inToday: boolean;
}

/**
 * Where a task is. Priorities and Today win over a `thisWeekAt` left behind by
 * a client that doesn't know about This week, and so does a scheduled date.
 */
export function taskPlacementOf(task: PlacedTask): TaskPlacement {
  if (task.recurring) return 'backlog';
  if (task.inPriorities) return 'priority';
  if (task.inToday) return 'today';
  return task.thisWeekAt && !task.scheduledFor ? 'week' : 'backlog';
}

/**
 * What moving a task writes on the task itself (Today and Priorities lists are
 * the caller's). Returns only what changes, so an empty object means there's
 * nothing to save. Staying in This week keeps the original time.
 */
export function placementChanges(
  to: TaskPlacement,
  task: { thisWeekAt?: string | null | undefined; scheduledFor?: string | null | undefined },
  now: string,
): { thisWeekAt?: string | null; scheduledFor?: null } {
  const thisWeekAt = to === 'week' ? (task.thisWeekAt || now) : null;
  return {
    ...(thisWeekAt !== (task.thisWeekAt ?? null) ? { thisWeekAt } : {}),
    // Brought in by hand before its day: the date is done. The Backlog is
    // where scheduled tasks wait, so moving there keeps it.
    ...(to !== 'backlog' && task.scheduledFor ? { scheduledFor: null } : {}),
  };
}

/**
 * What a status change writes about This week. Resolving stamps when, since
 * `updatedAt` moves on any later edit. Reopening the same day keeps the task
 * in This week; after that it had already left, so it goes to the Backlog.
 */
export function thisWeekStatusChanges(
  task: { status: string; thisWeekAt?: string | null | undefined; thisWeekResolvedAt?: string | null | undefined },
  status: string,
  now: string,
  isToday: (instant: string) => boolean,
): { thisWeekAt?: null; thisWeekResolvedAt?: string | null } {
  const resolved = statusPlacement(status) === 'end';
  if (!task.thisWeekAt || resolved === (statusPlacement(task.status) === 'end')) return {};
  if (resolved) return { thisWeekResolvedAt: now };
  const stays = !!task.thisWeekResolvedAt && isToday(task.thisWeekResolvedAt);
  return { ...(stays ? {} : { thisWeekAt: null }), thisWeekResolvedAt: null };
}

/**
 * The rows of the This week section: in the order they were added, resolved
 * ones last. A resolved task stays for the day it was resolved, like in Today;
 * one resolved by a client that doesn't stamp that leaves right away.
 */
export function thisWeekTasks<T>(
  tasks: readonly T[],
  read: (task: T) => PlacedTask & { status: string; thisWeekResolvedAt?: string | null | undefined },
  /** Only asked about resolved tasks in This week: it formats a date. */
  isToday: (instant: string) => boolean,
): T[] {
  return tasks
    .map(task => ({ task, view: read(task) }))
    .filter(({ view }) => taskPlacementOf(view) === 'week'
      && (statusPlacement(view.status) !== 'end' || (!!view.thisWeekResolvedAt && isToday(view.thisWeekResolvedAt))))
    .sort((a, b) =>
      Number(statusPlacement(a.view.status) === 'end') - Number(statusPlacement(b.view.status) === 'end')
      || (a.view.thisWeekAt ?? '').localeCompare(b.view.thisWeekAt ?? ''))
    .map(({ task }) => task);
}
