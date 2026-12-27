import { updateFor, type AvailableUpdate } from '@pomodoso/types/plugins';
import type { PluginRow } from '@pomodoso/types/plugins/rows';
import { useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';

import { getMobileSupabase, isAuthConfigured } from '@/lib/supabase';
import { latestListing, type LatestListing } from '@/utils/pluginDirectory';

import { isSupported } from './usePlugins';

/**
 * The signed-in user's id, null when signed out, undefined while unknown.
 * Not useAuth(): every instance of it also fetches /me and handles auth links.
 */
export function useUserId(): string | null | undefined {
  const [userId, setUserId] = useState<string | null | undefined>(isAuthConfigured() ? undefined : null);
  useEffect(() => {
    if (!isAuthConfigured()) return;
    const { data } = getMobileSupabase().auth.onAuthStateChange((_event, s) => setUserId(s?.user.id ?? null));
    return () => data.subscription.unsubscribe();
  }, []);
  return userId;
}

export interface DirectoryState {
  /** Plugin id → its available update. */
  updates: Map<string, AvailableUpdate>;
  /** Plugin ids the directory no longer has. */
  gone: Set<string>;
  /** Plugin ids the directory answered about. */
  checked: Set<string>;
}

/**
 * Available updates for the apps installed from the directory. Asked again
 * when the installs, their versions or the account change, and when the app
 * comes back to the foreground (latestListing limits it to once an hour).
 */
export function useAppUpdates(plugins: readonly PluginRow[] | undefined): DirectoryState {
  const userId = useUserId();
  const [found, setFound] = useState<ReadonlyMap<string, LatestListing>>(new Map());
  const [resumed, setResumed] = useState(0);
  const fromDirectory = (plugins ?? []).filter(p => p.source === 'directory' && isSupported(p));
  const key = fromDirectory.map(p => `${p.id}@${p.manifest.version}`).join(',');

  useEffect(() => {
    const sub = AppState.addEventListener('change', s => {
      if (s === 'active') setResumed(n => n + 1);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (userId === undefined) return;
    let live = true;
    void Promise.all(fromDirectory.map(async p => [p.id, await latestListing(p.slug)] as const)).then(answers => {
      if (live) setFound(new Map(answers.flatMap(([id, l]) => (l ? [[id, l] as const] : []))));
    });
    return () => {
      live = false;
    };
    // `key` stands for the installs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, userId, resumed]);

  // Compared with the stored version on every render, so an update that just
  // landed (here or through sync) stops showing at once.
  return useMemo(() => {
    const state: DirectoryState = { updates: new Map(), gone: new Set(), checked: new Set() };
    for (const p of plugins ?? []) {
      const l = p.source === 'directory' && isSupported(p) ? found.get(p.id) : undefined;
      if (!l) continue;
      state.checked.add(p.id);
      if (l.gone) state.gone.add(p.id);
      const update = l.manifest ? updateFor(p.manifest, l.manifest) : null;
      if (update) state.updates.set(p.id, update);
    }
    return state;
  }, [plugins, found]);
}
