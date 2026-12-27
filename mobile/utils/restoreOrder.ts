/**
 * The order a list had, over what it holds now: rows removed since stay out,
 * and rows added since stay after the row they follow today.
 */
export function restoreOrder(before: readonly string[], now: readonly string[]): string[] {
  const present = new Set(now);
  const result = before.filter(id => present.has(id));
  const placed = new Set(result);
  now.forEach((id, i) => {
    if (placed.has(id)) return;
    result.splice(i === 0 ? 0 : result.indexOf(now[i - 1]!) + 1, 0, id);
    placed.add(id);
  });
  return result;
}
