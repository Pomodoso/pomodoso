// The month grid behind the date picker. Days are calendar days (YYYY-MM-DD),
// never instants, so no timezone can move them.

/** A month (YYYY-MM) shifted by n months. */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

/** The month's weeks, starting on `weekStart` (0=Mon … 6=Sun); null outside the month. */
export function monthGrid(month: string, weekStart: number): (string | null)[][] {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const lead = ((new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7 - weekStart + 7) % 7;
  const length = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let d = 1; d <= length; d++) cells.push(`${month}-${String(d).padStart(2, '0')}`);
  while (cells.length % 7 !== 0) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}
