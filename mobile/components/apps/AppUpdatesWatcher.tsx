import { habitDeclarationChanged, habitLinkId, isAutomaticUpdate } from '@pomodoso/types/plugins';
import { useEffect, useRef } from 'react';

import { useAppUpdates, useUserId } from '@/hooks/useAppUpdates';
import { usePlugins } from '@/hooks/usePlugins';
import { applyPluginUpdate } from '@/utils/plugins';

// Applies the small updates of apps that allow it, from any screen, while
// signed in (mobile's side of the extension's UpdatesWatcher). One exception:
// an update that would disconnect a habit waits for the user, who is told on
// the update screen; nothing here could say so without interrupting.

export function AppUpdatesWatcher(): null {
  const userId = useUserId();
  const plugins = usePlugins();
  const { updates } = useAppUpdates(plugins);
  // Each version is tried once per launch, so a failing one doesn't retry in a loop.
  const tried = useRef(new Set<string>());

  useEffect(() => {
    if (!userId || !plugins) return;
    for (const [id, u] of updates) {
      const p = plugins.find(x => x.id === id);
      if (!p || !isAutomaticUpdate(p.autoUpdate, u)) continue;
      if (habitLinkId(p.settings) && habitDeclarationChanged(p.manifest, u.next)) continue;
      const attempt = `${id}@${u.next.version}`;
      if (tried.current.has(attempt)) continue;
      tried.current.add(attempt);
      try {
        applyPluginUpdate(id, u.next);
      } catch (e) {
        console.warn('Could not update the app', e);
      }
    }
  }, [userId, plugins, updates]);

  return null;
}
