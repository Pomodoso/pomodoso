import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

/**
 * Runs `save` when the app leaves the foreground and on unmount, for text
 * fields that otherwise only save on blur.
 */
export function useSaveOnLeave(save: () => void): void {
  const latest = useRef(save);
  latest.current = save;
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'active') latest.current();
    });
    return () => {
      sub.remove();
      latest.current();
    };
  }, []);
}
