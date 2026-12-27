import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

/**
 * Runs `save` when the app goes to the background and on unmount, for text
 * fields that otherwise only save on blur. Not on 'inactive': Control Center
 * and the like would trim or remount a field in the middle of being typed.
 */
export function useSaveOnLeave(save: () => void): void {
  const latest = useRef(save);
  latest.current = save;
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state === 'background') latest.current();
    });
    return () => {
      sub.remove();
      latest.current();
    };
  }, []);
}
