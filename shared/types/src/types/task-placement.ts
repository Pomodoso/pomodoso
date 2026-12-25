import { statusPlacement } from './ordering.ts';

/** Where a new task goes, as picked in the create form. */
export type TaskPlacement = 'backlog' | 'today' | 'priority';

export const TASK_PLACEMENTS: ReadonlyArray<{ value: TaskPlacement; label: string }> = [
  { value: 'backlog', label: 'Backlog' },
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
