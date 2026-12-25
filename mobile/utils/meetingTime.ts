import { isAllDayMeetingTime } from '@pomodoso/types';

export { isAllDayMeetingTime };

// A bare all-day date parsed with `new Date()` is UTC midnight, the day before
// for any timezone behind UTC; here it is local midnight.
export function parseMeetingTime(time: string): Date {
  if (isAllDayMeetingTime(time)) {
    const [y, m, d] = time.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  return new Date(time);
}
