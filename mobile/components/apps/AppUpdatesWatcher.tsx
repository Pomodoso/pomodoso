import { disconnectsHabit, isAutomaticUpdate, type AvailableUpdate } from '@pomodoso/types/plugins';
import type { PluginRow } from '@pomodoso/types/plugins/rows';
import { useEffect, useRef } from 'react';

import { useAppUpdates, useUserId } from '@/hooks/useAppUpdates';
import { usePlugins } from '@/hooks/usePlugins';
import { catchUp } from '@/utils/pluginCatchUp';
import { updateAfterSync } from '@/utils/plugins';

// Applies the small updates of apps that allow it, from any screen, while
// signed in (mobile's side of the extension's UpdatesWatcher). With sync on,
// only after a sync that worked, so it can't overwrite what another device
// did. One exception to the extension's rule: an update that would disconnect
// a habit waits for the user, who is told on the update screen.

const automatic = (p: PluginRow, u: AvailableUpdate) => isAutomaticUpdate(p.autoUpdate, u) && !disconnectsHabit(p, u.next);

export function AppUpdatesWatcher(): null {
  const userId = useUserId();
  const plugins = usePlugins();
  const { updates } = useAppUpdates(plugins);
  // Each version is applied (or fails) once per launch, so a failing one doesn't
  // retry in a loop. One that couldn't sync first is tried again later.
  const tried = useRef(new Set<string>());

  useEffect(() => {
    if (!userId || !plugins) return;
    for (const [id, u] of updates) {
      const p = plugins.find(x => x.id === id);
      if (!p || !automatic(p, u)) continue;
      const attempt = `${id}@${u.next.version}`;
      if (tried.current.has(attempt)) continue;
      tried.current.add(attempt);
      void updateAfterSync(id, u.next, catchUp, automatic)
        .then(outcome => {
          if (outcome !== 'applied') tried.current.delete(attempt);
        })
        .catch(e => console.warn('Could not update the app', e));
    }
  }, [userId, plugins, updates]);

  return null;
}
