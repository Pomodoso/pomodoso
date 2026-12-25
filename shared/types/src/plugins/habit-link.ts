// The keys of an app's connection to a habit (habit.ts), kept free of the app
// engine so backup and database code can use them without pulling it in.

import type { PluginManifest } from './manifest.ts';

/**
 * Settings key holding the connected habit's id. Reserved like
 * SHOW_ON_TODAY_KEY: a file's setting keys can't have a `:`, so it can neither
 * declare nor read it. It syncs and is backed up with the install.
 */
export const HABIT_LINK_KEY = 'habit:link';

/**
 * Local setting: which records already counted today (`{ day, ids }`), so one
 * that stops and starts matching again doesn't count twice. Device state.
 */
export const APP_HABIT_COUNTED_KEY = 'app_habit_counted';

export function habitLinkId(settings: Record<string, unknown> | undefined): string | undefined {
  const id = settings?.[HABIT_LINK_KEY];
  return typeof id === 'string' && id ? id : undefined;
}

/** `settings` without the connection: what a file, an export or an engine may see. */
export function withoutHabitLink(settings: Record<string, unknown>): Record<string, unknown> {
  if (!(HABIT_LINK_KEY in settings)) return settings;
  const { [HABIT_LINK_KEY]: _link, ...rest } = settings;
  return rest;
}

/** JSON with keys sorted: a manifest comes back from the server (JSONB) with them reordered. */
const canonical = (value: unknown) =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
  );

/** Whether two versions of a file differ in what counts toward a habit. The `label` is only wording. */
export function habitDeclarationChanged(prev: Pick<PluginManifest, 'habit'>, next: Pick<PluginManifest, 'habit'>): boolean {
  const counts = (m: Pick<PluginManifest, 'habit'>) => canonical({ time: m.habit?.time, done: m.habit?.done });
  return counts(prev) !== counts(next);
}

/**
 * The install's settings once its file changes from `prev` to `next`. The
 * permission was given to what the file declared then: if that changes, the
 * connection is dropped and the user picks again. Not for sync pulls: there the
 * file and the settings arrive in one row, and it may carry a newer choice.
 */
export function settingsAfterManifestChange(
  settings: Record<string, unknown>,
  prev: Pick<PluginManifest, 'habit'>,
  next: Pick<PluginManifest, 'habit'>,
): Record<string, unknown> {
  return habitDeclarationChanged(prev, next) ? withoutHabitLink(settings) : settings;
}
