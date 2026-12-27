/** A timer's digits: 05:09. */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** Whole minutes, so VoiceOver isn't given something new every second. */
export function spokenClock(seconds: number, what: string): string {
  const m = Math.floor(seconds / 60);
  return `${m} ${m === 1 ? 'minute' : 'minutes'} ${what}`;
}
