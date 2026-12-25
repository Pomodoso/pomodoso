import { useEffect, useMemo, useState } from 'react';

import { APP_TIMER_KEY, appTimerSeconds, type AppTimerState } from '@pomodoso/types/plugins';
import type { PluginTimer } from '@pomodoso/ui/plugins';

import { readAppTimer, startAppTimer, stopAppTimer } from '../../appTimer';
import { triggerSync } from '../../syncEngine';

/** The app clock as a screen sees it: the stored state, live, and a tick each second while it runs. */
export function useAppTimer(): PluginTimer {
  const [state, setState] = useState<AppTimerState | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    void readAppTimer().then(setState);
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && APP_TIMER_KEY in changes) {
        setState((changes[APP_TIMER_KEY]!.newValue as AppTimerState | undefined) ?? null);
      }
    };
    chrome.storage.onChanged.addListener(onChange);
    return () => chrome.storage.onChanged.removeListener(onChange);
  }, []);

  useEffect(() => {
    if (!state) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [state]);

  return useMemo(() => ({
    running: state,
    seconds: state ? appTimerSeconds(state, now) : 0,
    toggle: (recordId, field) => {
      const on = state?.recordId === recordId && state.field === field;
      void (on ? stopAppTimer() : startAppTimer(recordId, field)).then(() => triggerSync()).catch((e: unknown) => {
        window.alert(e instanceof Error ? e.message : "Couldn't save the time");
      });
    },
  }), [state, now]);
}
