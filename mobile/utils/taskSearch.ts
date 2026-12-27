/** Whether every word of the query is in the title, ticket or project name,
 *  ignoring case and accents. An empty query matches nothing. */
export function matchesTask(
  query: string,
  task: { title: string; ticketRef?: string | null },
  projectName?: string,
): boolean {
  const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const words = plain(query).split(/\s+/).filter(Boolean);
  const text = plain([task.title, task.ticketRef, projectName].filter(Boolean).join(' '));
  return words.length > 0 && words.every(word => text.includes(word));
}
