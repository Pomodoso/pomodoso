// Which plugin question to ask, and when. Pure: the popup persists the
// returned state in settings ('plugin_prompts') and renders the card.
//
// Rules (plugins-plan §7): a question never blocks the timer, it's a card the
// user can dismiss; at most one plugin question per break, rotating between
// plugins so none of them takes every break; `day_end` asks on the first open
// of the next day, until it's answered or dismissed. A `pick` also asks about
// the days before yesterday that are still empty (DAY_END_DAYS in all), newest
// first; a `yes` only asks about yesterday, since no answer there can't be told
// from a no.

import type { PluginRecord } from './compute.ts';
import { addDays } from './dates.ts';
import type { PluginHook } from './manifest.ts';
import type { PluginRow } from './rows.ts';
import { fieldLabel } from './view.ts';

export type PromptHook = Extract<PluginHook, { ask: string }>;

export interface PromptCandidate {
  plugin: PluginRow;
  /** Index in the manifest's `hooks`: with the plugin id, a stable hook id. */
  index: number;
  hook: PromptHook;
}

export interface PromptState {
  /** Increments once per break; `lastShown` compares these. */
  seq: number;
  /** The break being shown: its key, the hook picked for it, and whether it was answered or dismissed. */
  break?: { key: string; hook: string | null; done: boolean } | undefined;
  /** hook id → `seq` of the break it was last asked in. */
  lastShown: Record<string, number>;
  /** plugin id → `seq` of the break one of its questions was last asked in: turns go by app, not by hook. */
  lastShownApp: Record<string, number>;
  /** hook id → the last day a `day_end` question is closed for, as are all the days before it. */
  dayEnd: Record<string, string>;
}

export const EMPTY_PROMPT_STATE: PromptState = { seq: 0, lastShown: {}, lastShownApp: {}, dayEnd: {} };

export const hookId = (pluginId: string, index: number) => `${pluginId}#${index}`;

/** Prompt hooks for an event, from live, enabled plugins, in install order. */
export function promptHooks(plugins: readonly PluginRow[], on: PromptHook['on']): PromptCandidate[] {
  return [...plugins]
    .filter((p) => !p.deletedAt && p.enabled)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .flatMap((plugin) =>
      (plugin.manifest.hooks ?? []).flatMap((hook, index) =>
        'ask' in hook && hook.on === on ? [{ plugin, index, hook }] : [],
      ),
    );
}

/**
 * A break's key: the pomodoro session it follows, which the timer keeps
 * through pomo-done and the break (and survives midnight, unlike the daily
 * count). Without a session, the day and count stand in.
 */
export const breakKey = (sessionId: string | null, today: string, pomosCompletedToday: number) =>
  sessionId ? `session:${sessionId}` : `${today}#${pomosCompletedToday}`;

/**
 * The `pomodoro_end` question for this break. The first call for a new break
 * picks the app asked least recently (never asked first, then install
 * order), then that app's question asked least recently, and returns the
 * state to persist. Later calls for the same break return the same pick, so
 * reopening the popup doesn't rotate it. Turns go by app: one with three
 * questions doesn't get three turns for every one of another app.
 */
export function pickBreakPrompt(candidates: readonly PromptCandidate[], state: PromptState, key: string): PromptState {
  if (state.break?.key === key) return state;
  const seq = state.seq + 1;
  const lastApp = state.lastShownApp ?? {};
  let app: string | undefined;
  for (const c of candidates) if (app === undefined || (lastApp[c.plugin.id] ?? 0) < (lastApp[app] ?? 0)) app = c.plugin.id;
  let best: PromptCandidate | undefined;
  for (const c of candidates) {
    if (c.plugin.id !== app) continue;
    if (!best || (state.lastShown[hookId(c.plugin.id, c.index)] ?? 0) < (state.lastShown[hookId(best.plugin.id, best.index)] ?? 0)) best = c;
  }
  const id = best ? hookId(best.plugin.id, best.index) : null;
  return {
    ...state,
    seq,
    break: { key, hook: id, done: false },
    lastShown: id ? { ...state.lastShown, [id]: seq } : state.lastShown,
    lastShownApp: app ? { ...lastApp, [app]: seq } : lastApp,
  };
}

/** How far back a `day_end` pick asks, yesterday included. */
export const DAY_END_DAYS = 7;

/**
 * How long a card ignores clicks after it appears. The next day's card takes
 * the place of the one just answered, so the second click of a double click
 * would otherwise answer it too.
 */
export const PROMPT_ARM_MS = 400;

export interface PendingDayEnd {
  candidate: PromptCandidate;
  day: string;
  /** The same question is open for other days too: dismissing closes them all. */
  moreDays: boolean;
}

/**
 * The `day_end` question to ask now: the newest open day first, and within a
 * day in `candidates` order. A `pick` is open while that day's daily record
 * lacks the field; `dayEnd` closes a day and every one before it. Nothing is
 * asked about days before the plugin was installed.
 */
export function pendingDayEnd(
  candidates: readonly PromptCandidate[],
  state: PromptState,
  yesterday: string,
  recordsOf: (pluginId: string) => readonly PluginRecord[],
): PendingDayEnd | undefined {
  const isOpen = (c: PromptCandidate, day: string) => {
    if (c.plugin.installedOn > day) return false;
    const closed = state.dayEnd[hookId(c.plugin.id, c.index)];
    if (closed !== undefined && day <= closed) return false;
    const pick = c.hook.pick;
    if (!pick) return day === yesterday;
    const rec = recordsOf(c.plugin.id).find((r) => r.collection === pick.collection && r.day === day && !r.deleted_at);
    const v = rec?.data[pick.field];
    return v === undefined || v === null || v === '';
  };
  const days = Array.from({ length: DAY_END_DAYS }, (_, back) => addDays(yesterday, -back));
  for (const day of days) {
    const candidate = candidates.find((c) => isOpen(c, day));
    if (candidate) return { candidate, day, moreDays: days.some((d) => d !== day && isOpen(candidate, d)) };
  }
  return undefined;
}

/** A `YYYY-MM-DD` day as "Wed, Dec 23": a calendar date, the same in every timezone. */
export const promptDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

/**
 * The question for a day before yesterday, which the file's `ask` can't be
 * used for. It names the field: an app's two picks would otherwise read alike.
 */
export function earlierDayQuestion({ plugin, hook }: PromptCandidate, day: string): string {
  const field = plugin.manifest.collections.find((c) => c.key === hook.pick?.collection)?.fields.find((f) => f.key === hook.pick?.field);
  return `You haven't filled in ${field ? `${fieldLabel(field)} for ` : ''}${promptDay(day)}`;
}

/**
 * Noon of `day` in `timeZone`, as an ISO timestamp: an instant that is on
 * that local day whatever daylight saving does (changes happen at night).
 */
export function localNoon(day: string, timeZone: string): string {
  const guess = Date.parse(`${day}T12:00:00Z`);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(guess));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const offset = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute')) - guess;
  return new Date(guess - offset).toISOString();
}
