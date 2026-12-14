export interface TaskTicketIdDraft {
  original: string;
  text: string;
}

/** A blur writes only a genuine edit that hasn't already arrived via sync. */
export function taskTicketIdChange(draft: TaskTicketIdDraft | null, saved: string): string | null | undefined {
  if (!draft) return undefined;
  const next = draft.text.trim();
  if (next === draft.original.trim() || next === saved.trim()) return undefined;
  return next || null;
}
