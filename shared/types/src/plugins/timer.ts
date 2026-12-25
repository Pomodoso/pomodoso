// The clock on a `duration` field with `timer: true`: what both clients share.
// Each keeps the running state on its own device (never synced or backed up)
// and saves through its normal record write, so rules and limits apply.

import { fmtClock, habitTimerElapsed } from '../types/habit-timer.ts';
import type { PluginCollection, PluginField, PluginManifest } from './manifest.ts';
import type { AppTimerState } from './timer-state.ts';
import { formatMinutes } from './view.ts';

/** The most one run adds: a clock left running was forgotten, not used. */
export const APP_TIMER_MAX_SECONDS = 12 * 60 * 60;

/** Seconds the running clock stands for so far. */
export function appTimerSeconds(state: AppTimerState, now: number): number {
  return Math.min(habitTimerElapsed(state, now), APP_TIMER_MAX_SECONDS);
}

/** A collection's fields that have a clock. */
export function timerFields(c: PluginCollection | undefined): PluginField[] {
  return c?.kind === 'item' ? c.fields.filter((f) => f.timer) : [];
}

/** How the clock's button reads: the total in minutes, or the live clock. */
export function appClockLabel(minutes: unknown, runningSeconds: number | null): string {
  const total = typeof minutes === 'number' && Number.isFinite(minutes) ? minutes : 0;
  return runningSeconds === null ? formatMinutes(total) : fmtClock(total * 60 + runningSeconds);
}

/**
 * The record's data with what the clock ran added to its CURRENT value (it may
 * have been edited or synced since the start), in minutes to two decimals and
 * never past the field's `max`. Null when the field no longer has a clock:
 * the time has nowhere to go.
 */
export function appTimerData(
  manifest: PluginManifest,
  record: { collection: string; data: Record<string, unknown> },
  state: AppTimerState,
  now: number,
): Record<string, unknown> | null {
  const field = timerFields(manifest.collections.find((c) => c.key === record.collection)).find((f) => f.key === state.field);
  if (!field) return null;
  const seconds = appTimerSeconds(state, now);
  if (seconds === 0) return record.data;
  const stored = record.data[field.key] ?? field.default;
  const current = typeof stored === 'number' && Number.isFinite(stored) ? stored : 0;
  const sum = Math.round((current + seconds / 60) * 100) / 100;
  // A value already past `max` is left as it is, not cut down.
  const next = field.max === undefined ? sum : Math.min(sum, Math.max(field.max, current));
  return { ...record.data, [field.key]: next };
}
