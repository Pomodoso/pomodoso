import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';

import { syncWeekMeetings } from '@/utils/googleCalendar';

// The week last asked for: an answer for any other one is dropped.
let viewedWeek = '';

/** Imports the week on screen, for the workspaces in view. Re-checked on every
 *  focus, so a calendar connected meanwhile shows up; the cache makes it cheap. */
export function useWeekImport(weekFrom: string, scopeId: string | null) {
  const [status, setStatus] = useState<{ key: string; state: 'loading' | 'error' | 'done' }>({ key: '', state: 'done' });
  const key = `${scopeId}|${weekFrom}`;

  const load = useCallback((force: boolean) => {
    viewedWeek = key;
    setStatus({ key, state: 'loading' });
    void syncWeekMeetings(scopeId, weekFrom, { force, isCurrent: () => viewedWeek === key })
      .catch(() => false)
      .then(ok => {
        if (viewedWeek === key) setStatus({ key, state: ok ? 'done' : 'error' });
      });
  }, [key, scopeId, weekFrom]);

  useFocusEffect(useCallback(() => load(false), [load]));

  return {
    loading: status.key === key && status.state === 'loading',
    failed: status.key === key && status.state === 'error',
    retry: () => load(true),
  };
}
