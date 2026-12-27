import type { TimerDisplay } from '@/hooks/useTimer';

export function sessionLabel({ kind, mode }: Pick<TimerDisplay, 'kind' | 'mode'>): string {
  if (kind === 'long_break') return 'Long break';
  if (kind === 'short_break') return 'Short break';
  return mode === 'stopwatch' ? 'Stopwatch' : 'Focus session';
}
