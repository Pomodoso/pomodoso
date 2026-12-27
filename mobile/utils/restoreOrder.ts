/**
 * Puts one row back where `before` had it, over the list as it is now: after
 * the closest row that preceded it and is still there, else before the closest
 * that followed it. Every other row stays put, so a drag, a new task or a
 * synced order from meanwhile survives. Returns `now` itself when nothing moves.
 */
export function restorePosition(before: readonly string[], now: string[], id: string): string[] {
  const from = before.indexOf(id);
  if (from < 0 || !now.includes(id)) return now;
  const rest = now.filter(other => other !== id);
  const predecessor = before.slice(0, from).reverse().find(other => rest.includes(other));
  const successor = before.slice(from + 1).find(other => rest.includes(other));
  if (predecessor === undefined && successor === undefined) return now;
  rest.splice(predecessor !== undefined ? rest.indexOf(predecessor) + 1 : rest.indexOf(successor!), 0, id);
  return rest.every((other, i) => other === now[i]) ? now : rest;
}
