/** Stable UUID-shaped key for a habit on a local calendar date (YYYY-MM-DD).
 * Keep in sync with `habit_log_id` in the Rust backend. This is the existing
 * client encoding, not an RFC UUID v5 hash; changing it would break sync with
 * older clients. Postgres also deduplicates by (habit_id, date).
 */
export function habitLogId(habitId: string, date: string): string {
  const habit = habitId.replace(/-/g, '');
  const day = date.replace(/-/g, '');
  const p = (habit.substring(0, 24) + day).padEnd(32, '0').substring(0, 32);
  return `${p.substring(0, 8)}-${p.substring(8, 12)}-5${p.substring(13, 16)}-8${p.substring(17, 20)}-${p.substring(20, 32)}`;
}
