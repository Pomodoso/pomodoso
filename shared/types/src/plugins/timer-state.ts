// The stored state of an app clock (timer.ts). On its own, with no imports, so
// code that only reads or drops it doesn't pull in the app engine.

export const APP_TIMER_KEY = 'app_timer';

/** One app clock at a time. No app id: merging duplicate installs moves records. */
export interface AppTimerState {
  recordId: string;
  field: string;
  /** Epoch ms. */
  startedAt: number;
}

/** Local setting (extension): the run already saved, so it isn't saved twice. Device state. */
export const APP_TIMER_SAVED_KEY = 'app_timer_saved';
