/**
 * The order rows that hold the task, without it. Only those get written: a
 * write stamps `updatedAt`, and an untouched order with a new stamp would win
 * over another device's changes to Today.
 */
export function ordersWithout<T extends { priorityIds: string[]; todayIds: string[] }>(orders: T[], taskId: string): T[] {
  return orders
    .filter(o => o.priorityIds.includes(taskId) || o.todayIds.includes(taskId))
    .map(o => ({ ...o, priorityIds: o.priorityIds.filter(id => id !== taskId), todayIds: o.todayIds.filter(id => id !== taskId) }));
}
