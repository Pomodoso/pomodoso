// The keys of an app's connection to a habit (habit.ts), kept free of the app
// engine so backup and database code can use them without pulling it in.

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
