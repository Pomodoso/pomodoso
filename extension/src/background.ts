import type {
  ExtensionMessage,
  ExtensionResponse,
  TimerState,
  TimerStartPayload,
  TimerAttachPayload,
  TimerSettings,
  TicketRef,
} from '@pomodoso/types';
import { IDLE_TIMER_STATE, DEFAULT_TIMER_SETTINGS } from '@pomodoso/types';
import { db, getTimerSettingsFromDb, getTimezoneFromDb } from './db';
import { connectCalendar, syncTodayMeetings } from './calendarSync';
import { clearActiveTimerFromWorker, performBackgroundSync, pushActiveTimerFromWorker } from './syncEngine';
import { providerRuleAllows } from './ticketRules';
import { googleSignInFlow } from './authFlow';
import { AUTH_STORAGE_KEY } from './supabaseClient';
import { APP_TIMER_MESSAGE, type AppTimerOp } from './appTimer';
import { runAppTimerOp } from './appTimerBackground';
import { INSTALL_REQUEST_KEY, WEB_ORIGINS, isPluginSlug, type InstallRequest } from './installRequest';
import { WEB_URL } from './webUrl';
import { HABIT_TIMER_ALARM, HABIT_TIMER_MESSAGE, reachHabitTimerGoal, runHabitTimerOpInBackground, type HabitTimerOp } from './habitTimer';

import { createTimerQueue, runTimerUiEffect } from './timer-queue';
import { activeTimerBeacon } from './active-timer-beacon';
import { completedTimerSegmentEnd, timerSegmentId } from './timer-segment';
import { chromeTimerAlarms } from './timer-alarms';
import { LOCAL_TIMER_CONTROL_KEY, localTimerControlAllowed, nativeTimerControlResponse, nativeTimerPreviewResponse, registerNativeTimerPreview } from './native-timer-preview';

const enqueueTimer = createTimerQueue();
const timerAlarms = chromeTimerAlarms();
if (import.meta.env.VITE_MCP_TIMER_PREVIEW === 'true') {
  // Control is a separate build flag on top of the read-only preview.
  registerNativeTimerPreview(import.meta.env.VITE_MCP_TIMER_CONTROL === 'true'
    ? (value, stillCurrent) => nativeTimerControlResponse(value, {
      serialize: enqueueTimer, read: getTimerState, controlAllowed: localTimerControlAllowed,
      // A local agent starts a plain Pomodoro: no task, ticket or stopwatch.
      start: () => startTimerWithBeacon({ mode: 'pomodoro', taskId: null, taskTitle: null, ticketId: null, ticketExternalId: null }),
      pause: pausePomodoro, resume: resumePomodoro, stop: stopTimerWithBeacon,
    }, stillCurrent)
    : value => nativeTimerPreviewResponse(value, () => enqueueTimer(getTimerState)));
  // The change opt-in never outlives (or predates) a grant of the read
  // permission, including a revoke made while running a build without the
  // bridge: re-granting read access starts with changes off again.
  const withdrawControl = () => void chrome.storage.local.remove(LOCAL_TIMER_CONTROL_KEY);
  chrome.permissions.onRemoved.addListener(value => { if (value.permissions?.includes('nativeMessaging')) withdrawControl(); });
  chrome.permissions.onAdded.addListener(value => { if (value.permissions?.includes('nativeMessaging')) withdrawControl(); });
  void chrome.permissions.contains({ permissions: ['nativeMessaging'] }).then(granted => { if (!granted) withdrawControl(); }, () => {});
}
chrome.alarms.onAlarm.addListener(alarm => {
  const run = () => handleAlarm(alarm);
  const operation = alarm.name === HABIT_TIMER_ALARM || alarm.name === 'periodic-sync'
    ? run() : enqueueTimer(run);
  void operation.catch(error => console.error('Background alarm failed', error));
});
chrome.runtime.onMessage.addListener(handleMessage);

// ─── Uninstall survey ─────────────────────────────────────────────────────────
// Chrome opens this page right after the extension is removed (nothing of the
// extension runs by then): the web's short, anonymous "why did you remove
// it?". Only the version and the install day go along, nothing that
// identifies the user. The day rather than a count of days, so the page works
// out how long it was installed whenever the removal happens.

const INSTALLED_AT_KEY = 'installed_at';

async function setUninstallSurvey(): Promise<void> {
  try {
    const stored = await chrome.storage.local.get(INSTALLED_AT_KEY);
    const installedAt = stored[INSTALLED_AT_KEY] as string | undefined;
    const query = new URLSearchParams({ v: chrome.runtime.getManifest().version });
    // Unknown for installs from before this was recorded.
    if (installedAt) query.set('i', installedAt);
    await chrome.runtime.setUninstallURL(`${WEB_URL}/goodbye?${query}`);
  } catch { /* best effort */ }
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  void (async () => {
    if (reason === 'install') {
      await chrome.storage.local.set({ [INSTALLED_AT_KEY]: new Date().toISOString().slice(0, 10) });
    }
    await setUninstallSurvey();
  })();
});
// The URL Chrome holds doesn't survive every browser restart reliably, and the
// version in it changes on update; setting it again on startup keeps it right.
chrome.runtime.onStartup.addListener(() => { void setUninstallSurvey(); });

// Signed out (or the session expired): nothing can be edited, so a running app
// clock is saved and stopped rather than left counting.
chrome.storage.onChanged.addListener((changes, area) => {
  const auth = area === 'local' ? changes[AUTH_STORAGE_KEY] : undefined;
  if (auth && auth.newValue === undefined) {
    void runAppTimerOp({ op: 'stop' }).catch(err => console.warn('Could not stop the app clock', err));
  }
});

// ─── From the web app ─────────────────────────────────────────────────────────
// Relayed by content-scripts/web-bridge.ts, which only runs on Pomodoso's site;
// the tab's origin is checked again here. `web.ping` tells the page the
// extension is there; `web.apps.install` leaves a request for the popup, which
// shows the install preview; `web.apps.status` says whether one app (by its
// id) is installed and at which version, nothing else about it.

function isDashboardUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return new URL(url).pathname.startsWith('/dashboard/');
  } catch {
    return false;
  }
}

function handleWebMessage(
  msg: { type?: unknown; slug?: unknown },
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void,
): boolean {
  if (!sender.origin || !WEB_ORIGINS.has(sender.origin)) {
    sendResponse(null);
    return false;
  }
  if (msg.type === 'web.ping') {
    sendResponse({ ok: true, version: chrome.runtime.getManifest().version });
    return false;
  }
  // Only the dashboard asks (Published by you), so only it gets an answer.
  // This narrows who asks; the origin check above is the real boundary (any
  // page of the site could open a dashboard window).
  if (msg.type === 'web.apps.status' && isPluginSlug(msg.slug) && isDashboardUrl(sender.url)) {
    void db.plugins
      .where('slug')
      .equals(msg.slug)
      .toArray()
      .then((rows) => {
        const live = rows.find((r) => !r.deletedAt);
        sendResponse(live ? { ok: true, installed: true, version: live.manifest.version } : { ok: true, installed: false });
      })
      .catch(() => sendResponse(null));
    return true;
  }
  if (msg.type === 'web.apps.install' && isPluginSlug(msg.slug)) {
    const request: InstallRequest = { slug: msg.slug, at: Date.now() };
    void chrome.storage.local
      .set({ [INSTALL_REQUEST_KEY]: request })
      .then(() => chrome.action.openPopup())
      .then(() => sendResponse({ ok: true, opened: true }))
      // No popup without a focused window: the request waits for the next open.
      .catch(() => sendResponse({ ok: true, opened: false }));
    return true;
  }
  sendResponse(null);
  return false;
}

// ─── Background sync ──────────────────────────────────────────────────────────
// The popup's debounced sync dies the moment the popup closes (click-away), so
// the service worker owns the durable copy: popup mutations send 'sync.request'
// and a periodic alarm pulls remote changes so other devices' edits land even
// with the popup closed (Dexie liveQuery propagates them to an open UI).

chrome.alarms.create('periodic-sync', { periodInMinutes: 1 });

let syncDebounce: ReturnType<typeof setTimeout> | null = null;

function scheduleBackgroundSync(delayMs = 2500): void {
  if (syncDebounce) clearTimeout(syncDebounce);
  syncDebounce = setTimeout(() => {
    syncDebounce = null;
    void performBackgroundSync().catch((err: unknown) => console.warn('[bg-sync]', err));
  }, delayMs);
}

// ─── Tab messaging ───────────────────────────────────────────────────────────

async function sendToActiveTab(message: unknown): Promise<void> {
  await runTimerUiEffect(async signal => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    // If the query ran past its deadline, don't dispatch an obsolete effect.
    if (!signal.aborted && tab?.id) await chrome.tabs.sendMessage(tab.id, message);
  });
}

// ─── Storage helpers ──────────────────────────────────────────────────────────

function todayLocalDate(): string {
  return new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in local timezone
}

async function getTimerState(): Promise<TimerState> {
  const result = await chrome.storage.local.get('timerState');
  const stored = result['timerState'] as TimerState | undefined;
  // Validate against new schema — fall back to idle if stored state is stale
  if (!stored || !('pomodoroStartedAt' in stored)) {
    return { ...IDLE_TIMER_STATE };
  }
  // Reset daily counter if the date has changed (null means unknown date, not a past date)
  if (stored.pomosDate !== null && stored.pomosDate !== todayLocalDate()) {
    return { ...stored, pomosCompletedToday: 0, pomosDate: null };
  }
  return stored;
}

async function setTimerState(state: TimerState): Promise<void> {
  await chrome.storage.local.set({ timerState: state });
  updateBadge(state);
}

async function getTimerSettings(): Promise<TimerSettings> {
  try {
    return await getTimerSettingsFromDb();
  } catch {
    // Dexie unavailable (e.g. before migration) — fall back to chrome.storage.local
    const result = await chrome.storage.local.get('pom_timer_settings');
    return (result['pom_timer_settings'] as TimerSettings | undefined) ?? { ...DEFAULT_TIMER_SETTINGS };
  }
}

async function getDetectedTicket(): Promise<TicketRef | null> {
  const result = await chrome.storage.local.get('detectedTicket');
  return (result['detectedTicket'] as TicketRef | undefined) ?? null;
}

// ─── Badge ───────────────────────────────────────────────────────────────────

function updateBadge(state: TimerState): void {
  if (state.status === 'idle') {
    chrome.action.setBadgeText({ text: '' });
    return;
  }

  let text = '';
  let color = '#6B6960';

  if (state.status === 'active') {
    if (state.mode === 'pomodoro' && state.pomodoroStartedAt !== null && state.plannedDurationSeconds !== null) {
      const elapsed = Math.floor((Date.now() - state.pomodoroStartedAt) / 1000);
      const remaining = Math.max(0, state.plannedDurationSeconds - elapsed);
      text = String(Math.ceil(remaining / 60));
      color = '#4A6FA5';
    } else if (state.mode === 'stopwatch' && state.taskSegmentStartedAt !== null) {
      const elapsed = Math.floor((Date.now() - state.taskSegmentStartedAt) / 1000);
      text = String(Math.floor(elapsed / 60)) + 'm';
      color = '#4A7C4A';
    }
  } else if (state.status === 'paused') {
    text = '⏸';
    color = '#B07A1F';
  } else if (state.status === 'break') {
    text = '☕';
    color = '#4A7C4A';
  } else if (state.status === 'pomo-done') {
    if (state.breakPromptEndsAt) {
      const mins = Math.ceil(Math.max(0, state.breakPromptEndsAt - Date.now()) / 60000);
      text = mins > 0 ? `${mins}m` : '0';
    } else {
      text = '🍅';
    }
    color = '#B07A1F';
  } else if (state.status === 'break-done') {
    text = '!';
    color = '#4A7C4A';
  }

  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color });
}

// ─── Mini window helpers ──────────────────────────────────────────────────────

async function openMiniWindow(): Promise<void> {
  // Close any existing mini window first
  await closeMiniWindow();
  try {
    const browserWin = await chrome.windows.getCurrent();
    const left = Math.round((browserWin.left ?? 0) + (browserWin.width ?? 1280) - 340);
    const top = Math.round((browserWin.top ?? 0) + 60);
    const win = await chrome.windows.create({
      url: chrome.runtime.getURL('popup/mini.html'),
      type: 'popup',
      width: 320,
      height: 130,
      left,
      top,
      focused: false,
    });
    await chrome.storage.local.set({ miniWindowId: win?.id ?? null });
  } catch { /* window creation failed (e.g. no browser window visible) */ }
}

async function closeMiniWindow(): Promise<void> {
  const result = await chrome.storage.local.get('miniWindowId');
  const id = result['miniWindowId'] as number | null | undefined;
  if (id != null) {
    try { await chrome.windows.remove(id); } catch { /* already closed */ }
    await chrome.storage.local.remove('miniWindowId');
  }
}

// ─── Alarm handler ────────────────────────────────────────────────────────────

async function handleAlarm(alarm: chrome.alarms.Alarm): Promise<void> {
  if (alarm.name === HABIT_TIMER_ALARM) {
    // A timer habit reached its goal. It's done now (committed), and the
    // clock keeps running: more time still counts.
    const reached = await reachHabitTimerGoal();
    if (!reached) return;
    await sendToActiveTab({ type: 'sound.play', event: 'task-done' });
    chrome.notifications.create(`habit-timer-${Date.now()}`, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
      title: `${reached.name}: ${reached.goal} done ✓`,
      message: 'Goal reached. The clock keeps going; stop it whenever you like.',
      priority: 2,
    });
    return;
  }
  if (alarm.name === 'periodic-sync') {
    void performBackgroundSync().catch(() => { /* offline / signed out — retry next tick */ });
    return;
  }

  if (alarm.name === 'badge-tick') {
    updateBadge(await getTimerState());
    return;
  }
  const kind = await timerAlarms.claim(alarm.name);
  if (kind === 'pomo-countdown') {
    const state = await getTimerState();
    if (state.status !== 'active' || state.mode !== 'pomodoro') return;
    await openMiniWindow();
    return;
  }

  if (kind === 'break-countdown') {
    const state = await getTimerState();
    if (state.status !== 'break') return;
    await openMiniWindow();
    return;
  }

  if (kind === 'pomo-end') {
    const state = await getTimerState();
    if (state.status !== 'active' || state.mode !== 'pomodoro') return;

    const settings = await getTimerSettings();

    let pendingSegment: TimerState['pendingSegment'];
    try {
      pendingSegment = await recordCompletedTimerSegment(state);
    } catch (error) {
      // A delivered alarm doesn't fire again. Retry the completion in a
      // minute instead of leaving the timer active at 0:00; the stable
      // segment id keeps a retry from logging the time twice.
      await timerAlarms.schedule('pomo-end', 1);
      throw error;
    }

    const newCount = state.pomosCompletedToday + 1;
    const isLongBreak = newCount % settings.longBreakEvery === 0;
    const breakDuration = isLongBreak ? settings.longBreakSeconds : settings.shortBreakSeconds;

    const promptEndsAt = Date.now() + 3 * 1000;

    const updated: TimerState = {
      ...IDLE_TIMER_STATE,
      status: 'pomo-done',
      sessionId: state.sessionId,
      taskId: state.taskId,
      taskTitle: state.taskTitle,
      ticketExternalId: state.ticketExternalId,
      pendingBreakDurationSeconds: breakDuration,
      breakPromptEndsAt: promptEndsAt,
      pendingSegment,
      pomosCompletedToday: newCount,
      pomosDate: todayLocalDate(),
      pomosGoal: state.pomosGoal,
    };

    await setTimerState(updated);
    // A finished Pomodoro isn't running any more: withdraw it (as mobile does).
    updateActiveTimerBeacon(updated);
    await chrome.alarms.clear('badge-tick');
    await timerAlarms.schedule('break-prompt-end', 3 / 60);
    await chrome.alarms.create('badge-tick', { periodInMinutes: 1 / 6 }); // update badge every 10s
    await sendToActiveTab({ type: 'breakPrompt.show', endsAt: promptEndsAt, pomosCount: newCount, pomosGoal: state.pomosGoal });
    await sendToActiveTab({ type: 'sound.play', event: 'pomo-done' });
    // Mini window already open from pomo-countdown; state change to pomo-done triggers its transition

    chrome.notifications.create('pomo-complete', {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
      title: 'Pomodoro complete! 🍅',
      message: `${Math.round((state.plannedDurationSeconds ?? 25 * 60) / 60)} min of focus. Time for a ${isLongBreak ? 'long ' : ''}break.`,
      priority: 2,
    });
  }

  if (kind === 'break-end') {
    const state = await getTimerState();
    if (state.status !== 'break') return;

    const autoStartDelay = 30; // seconds until next pomo auto-starts
    const autoStartsAt = Date.now() + autoStartDelay * 1000;

    const updated: TimerState = {
      ...IDLE_TIMER_STATE,
      status: 'break-done',
      taskId: state.taskId,
      taskTitle: state.taskTitle,
      ticketExternalId: state.ticketExternalId,
      pendingSegment: state.pendingSegment,
      pomosCompletedToday: state.pomosCompletedToday,
      pomosDate: state.pomosDate,
      pomosGoal: state.pomosGoal,
      breakPromptEndsAt: autoStartsAt,
    };

    await setTimerState(updated);
    await chrome.alarms.clear('badge-tick');
    await timerAlarms.schedule('pomo-autostart', autoStartDelay / 60);
    await chrome.alarms.create('badge-tick', { periodInMinutes: 1 / 6 });

    await sendToActiveTab({
      type: 'breakPrompt.breakEnded',
      startsAt: autoStartsAt,
      pomosCount: updated.pomosCompletedToday,
      pomosGoal: updated.pomosGoal,
    });
    await sendToActiveTab({ type: 'sound.play', event: 'break-done' });

    chrome.notifications.create('break-complete', {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
      title: 'Break\'s over! 🏃',
      message: 'Next pomodoro starts in 30 seconds.',
      priority: 1,
    });
  }

  if (kind === 'break-prompt-end') {
    const state = await getTimerState();
    if (state.status !== 'pomo-done') return;
    await startBreak();
    // overlay transitions via breakPrompt.breakStarted sent inside startBreak
  }

  if (kind === 'pomo-autostart') {
    const state = await getTimerState();
    if (state.status !== 'break-done') return;
    await startNextPomo();
    await sendToActiveTab({ type: 'breakPrompt.hide' });
  }

}

// ─── Message handler ──────────────────────────────────────────────────────────

function handleMessage(
  message: ExtensionMessage,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (response: ExtensionResponse) => void,
): boolean {
  const type = (message as { type?: unknown }).type;
  if (typeof type === 'string' && type.startsWith('web.')) return handleWebMessage(message as { type?: unknown }, _sender, sendResponse as (response: unknown) => void);
  if (type === 'timer.discardLocalData' && (_sender.id !== chrome.runtime.id || _sender.url !== chrome.runtime.getURL('popup/index.html'))) {
    sendResponse({ ok: false, error: 'Timer reset is only available from the sync choice dialog.' });
    return false;
  }
  // The habit clock: every change runs here, one at a time (habitTimer.ts).
  if (type === HABIT_TIMER_MESSAGE) {
    runHabitTimerOpInBackground((message as unknown as { op: HabitTimerOp }).op)
      .then(() => sendResponse({ ok: true, data: null }))
      .catch((err: unknown) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }
  // The app clock, likewise (appTimerBackground.ts).
  if (type === APP_TIMER_MESSAGE) {
    runAppTimerOp((message as unknown as { op: AppTimerOp }).op)
      .then(() => sendResponse({ ok: true, data: null }))
      .catch((err: unknown) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }
  const operation = typeof type === 'string' && type.startsWith('timer.')
    ? enqueueTimer(() => handleMessageAsync(message))
    : handleMessageAsync(message);
  operation.then((data) => sendResponse({ ok: true, data }))
    .catch((err: unknown) =>
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
    );
  return true;
}

async function handleMessageAsync(message: ExtensionMessage): Promise<unknown> {
  switch (message.type) {
    case 'timer.getState':
      return getTimerState();

    case 'timer.start':
      return startTimerWithBeacon(message.payload);

    case 'timer.attachTask':
      return attachTask(message.payload);

    case 'timer.detachTask':
      return detachTask();

    case 'timer.pause':
      return pausePomodoro();

    case 'timer.resume':
      return resumePomodoro();

    case 'timer.complete':
      return completePomodoro();

    case 'timer.startBreak':
      return startBreak();

    case 'timer.snooze':
      return snooze();

    case 'timer.stop':
      return stopTimerWithBeacon();

    case 'timer.clearPendingSegment':
      return clearPendingSegment();

    case 'timer.discardLocalData':
      await timerAlarms.clearAll();
      await chrome.alarms.clear('badge-tick');
      await setTimerState({ ...IDLE_TIMER_STATE });
      await closeMiniWindow();
      await sendToActiveTab({ type: 'breakPrompt.hide' });
      return null;

    case 'timer.extendBreak':
      return extendBreak();

    case 'timer.startNextPomo':
      return startNextPomo();

    case 'ticket.detected': {
      let ticket = message.payload;
      // Respect the user's detection rules: a disabled (or pattern-edited)
      // preset rule silences its native content script.
      if (ticket) {
        try {
          const rules = await db.detectionRules.toArray();
          if (!providerRuleAllows(rules, ticket)) ticket = null;
        } catch { /* Dexie unavailable — fail open */ }
      }
      await chrome.storage.local.set({ detectedTicket: ticket });
      return null;
    }

    case 'ticket.getDetected':
      return getDetectedTicket();

    case 'sync.request':
      scheduleBackgroundSync();
      return null;

    case 'auth.googleSignIn':
      return googleSignInFlow();

    case 'calendar.connect': {
      try {
        const result = await connectCalendar(message.wsId);
        await chrome.storage.local.remove('calendar_connect_error');
        // Signal popup to open calendar settings so the user can select calendars
        await chrome.storage.local.set({ calendar_just_connected: message.wsId });
        // Kick off an immediate sync using the configured timezone (falls back to system)
        const tz = await getTimezoneFromDb();
        void syncTodayMeetings(message.wsId, tz).catch(() => {});
        return result;
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Connection failed';
        await chrome.storage.local.set({ calendar_connect_error: msg });
        throw e;
      }
    }
  }
}

// ─── Timer actions ────────────────────────────────────────────────────────────

/** The Pro `active_timer` beacon is stamped here, inside the timer queue, for
 *  every source (popup, bridge). Stamping in the caller after the reply would
 *  let a popup start and an agent stop reach the server in the wrong order.
 *  Best effort, never part of the reply; Free/limited never push. */
function updateActiveTimerBeacon(state: TimerState): void {
  const beacon = activeTimerBeacon(state, Date.now());
  if (!beacon) { void clearActiveTimerFromWorker(); return; }
  void pushActiveTimerFromWorker(beacon.startedAt, beacon.mode, beacon.taskId,
    Intl.DateTimeFormat().resolvedOptions().timeZone, beacon.durationSeconds);
}

async function startTimerWithBeacon(payload: TimerStartPayload): Promise<TimerState> {
  const state = await startTimer(payload);
  updateActiveTimerBeacon(state);
  return state;
}

async function stopTimerWithBeacon(): Promise<TimerState> {
  // One `active_timer` row per user: only touch it if this device had a timer
  // running before the stop or after it (a meeting stop resuming a Pomodoro).
  // Stopping a leftover break here mustn't wipe another device's Pomodoro.
  const before = await getTimerState();
  const state = await stopTimer();
  if (before.status === 'active' || state.status === 'active') updateActiveTimerBeacon(state);
  return state;
}

async function startTimer(payload: TimerStartPayload): Promise<TimerState> {
  const current = await getTimerState();
  const settings = await getTimerSettings();

  // If a pomodoro is active/paused and a stopwatch is starting (meeting), save the pomo
  let pausedPomodoro: TimerState['pausedPomodoro'] = null;
  if ((current.status === 'active' || current.status === 'paused') && current.mode === 'pomodoro' && payload.mode === 'stopwatch') {
    const elapsed = current.pomodoroStartedAt
      ? Math.floor((Date.now() - current.pomodoroStartedAt) / 1000)
      : 0;
    const planned = current.plannedDurationSeconds ?? settings.focusSeconds;
    const remaining = Math.max(0, planned - elapsed);
    pausedPomodoro = { remainingSeconds: remaining, plannedDurationSeconds: planned };
  }

  await timerAlarms.clearAll();

  const now = Date.now();
  const plannedDuration = payload.mode === 'pomodoro' ? settings.focusSeconds : null;

  const state: TimerState = {
    ...IDLE_TIMER_STATE,
    status: 'active',
    mode: payload.mode,
    sessionId: crypto.randomUUID(),
    pomodoroStartedAt: payload.mode === 'pomodoro' ? now : null,
    plannedDurationSeconds: plannedDuration,
    taskId: payload.taskId,
    taskTitle: payload.taskTitle,
    ticketId: payload.ticketId,
    ticketExternalId: payload.ticketExternalId,
    taskSegmentStartedAt: payload.taskId ? now : null,
    pausedPomodoro,
    pomosCompletedToday: current.pomosCompletedToday,
    pomosDate: current.pomosDate,
    pomosGoal: settings.dailyGoal,
  };

  await setTimerState(state);

  if (payload.mode === 'pomodoro') {
    await timerAlarms.schedule('pomo-end', settings.focusSeconds / 60);
    if (settings.focusSeconds > 10) await timerAlarms.schedule('pomo-countdown', (settings.focusSeconds - 10) / 60);
  }

  await chrome.alarms.create('badge-tick', { periodInMinutes: 1 });

  return state;
}

async function attachTask(payload: TimerAttachPayload): Promise<TimerState> {
  const state = await getTimerState();
  if (state.status !== 'active') return state;

  // Capture the segment for the outgoing task
  let pendingSegment = state.pendingSegment;
  if (state.taskId && state.taskSegmentStartedAt) {
    const durationSeconds = Math.floor((Date.now() - state.taskSegmentStartedAt) / 1000);
    if (durationSeconds > 0) {
      pendingSegment = {
        taskId: state.taskId,
        durationSeconds,
        startedAt: new Date(state.taskSegmentStartedAt).toISOString(),
      };
    }
  }

  const updated: TimerState = {
    ...state,
    taskId: payload.taskId,
    taskTitle: payload.taskTitle,
    ticketId: payload.ticketId,
    ticketExternalId: payload.ticketExternalId,
    taskSegmentStartedAt: Date.now(),
    pendingSegment,
  };

  await setTimerState(updated);
  return updated;
}

async function detachTask(): Promise<TimerState> {
  const state = await getTimerState();
  if (state.status !== 'active') return state;

  // Capture the segment for the detaching task
  let pendingSegment = state.pendingSegment;
  if (state.taskId && state.taskSegmentStartedAt) {
    const durationSeconds = Math.floor((Date.now() - state.taskSegmentStartedAt) / 1000);
    if (durationSeconds > 0) {
      pendingSegment = {
        taskId: state.taskId,
        durationSeconds,
        startedAt: new Date(state.taskSegmentStartedAt).toISOString(),
      };
    }
  }

  const updated: TimerState = {
    ...state,
    taskId: null,
    taskTitle: null,
    ticketId: null,
    ticketExternalId: null,
    taskSegmentStartedAt: null,
    pendingSegment,
  };

  await setTimerState(updated);
  return updated;
}

async function pausePomodoro(): Promise<TimerState> {
  const state = await getTimerState();
  if (state.status !== 'active' || state.mode !== 'pomodoro') return state;

  await timerAlarms.clear('pomo-end', 'pomo-countdown');
  await chrome.alarms.clear('badge-tick');

  const updated: TimerState = { ...state, status: 'paused', pomoPausedAt: Date.now() };
  await setTimerState(updated);
  updateActiveTimerBeacon(updated);
  return updated;
}

async function resumePomodoro(): Promise<TimerState> {
  const state = await getTimerState();
  if (state.status !== 'paused' || state.mode !== 'pomodoro') return state;
  if (state.pomodoroStartedAt === null || state.pomoPausedAt === null || state.plannedDurationSeconds === null) return state;

  const pausedElapsed = Math.floor((state.pomoPausedAt - state.pomodoroStartedAt) / 1000);
  const remaining = Math.max(0, state.plannedDurationSeconds - pausedElapsed);

  if (remaining <= 0) {
    return completePomodoro();
  }

  // Shift pomodoroStartedAt forward by the pause duration so remaining is correct
  const pauseDuration = Date.now() - state.pomoPausedAt;
  const updated: TimerState = {
    ...state,
    status: 'active',
    pomodoroStartedAt: state.pomodoroStartedAt + pauseDuration,
    pomoPausedAt: null,
  };

  await setTimerState(updated);
  updateActiveTimerBeacon(updated);
  await timerAlarms.schedule('pomo-end', remaining / 60);
  if (remaining > 10) await timerAlarms.schedule('pomo-countdown', (remaining - 10) / 60);
  await chrome.alarms.create('badge-tick', { periodInMinutes: 1 });

  return updated;
}

/** Completion can run with no popup. Commit the active segment in the worker
 * before publishing the new timer state. Keep any earlier pending segment
 * from a task switch for the legacy popup path. */
async function recordCompletedTimerSegment(state: TimerState): Promise<TimerState['pendingSegment']> {
  const { taskId, taskSegmentStartedAt, pendingSegment } = state;
  if (!taskId || taskSegmentStartedAt === null) return pendingSegment;
  const durationSeconds = Math.floor((completedTimerSegmentEnd(state, Date.now()) - taskSegmentStartedAt) / 1000);
  if (durationSeconds <= 0) return pendingSegment;
  const startedAt = new Date(taskSegmentStartedAt).toISOString();
  try {
    const id = await timerSegmentId(taskId, state.sessionId, taskSegmentStartedAt);
    const changed = await db.transaction('rw', db.tasks, async () => {
      const task = await db.tasks.get(taskId);
      if (!task || task.deletedAt || task.timeLogs?.some(log => log.id === id)
        || task.deletedTimeLogs?.some(log => log.id === id)) return false;
      await db.tasks.update(taskId, {
        timeLogs: [...(task.timeLogs ?? []), { id, startedAt, durationSeconds, mode: state.mode }],
        updatedAt: new Date().toISOString(),
      });
      return true;
    });
    if (changed) scheduleBackgroundSync();
    return pendingSegment;
  } catch (error) {
    // A previous task switch already needs the single legacy pending slot.
    // Do not advance the timer (and lose either segment) in that case.
    if (pendingSegment) throw error;
    return { taskId, startedAt, durationSeconds };
  }
}

async function completePomodoro(): Promise<TimerState> {
  const state = await getTimerState();
  if (state.status === 'break' || state.status === 'pomo-done') return state;

  const settings = await getTimerSettings();

  const pendingSegment = await recordCompletedTimerSegment(state);

  await timerAlarms.clear('pomo-end', 'pomo-countdown');
  await chrome.alarms.clear('badge-tick');

  const newCount = state.pomosCompletedToday + 1;
  const isLongBreak = newCount % settings.longBreakEvery === 0;
  const breakDuration = isLongBreak ? settings.longBreakSeconds : settings.shortBreakSeconds;

  const promptEndsAt = Date.now() + 3 * 1000;

  const updated: TimerState = {
    ...IDLE_TIMER_STATE,
    status: 'pomo-done',
    sessionId: state.sessionId,
    taskId: state.taskId,
    taskTitle: state.taskTitle,
    ticketExternalId: state.ticketExternalId,
    pendingBreakDurationSeconds: breakDuration,
    breakPromptEndsAt: promptEndsAt,
    pendingSegment,
    pomosCompletedToday: newCount,
    pomosDate: todayLocalDate(),
    pomosGoal: state.pomosGoal,
  };

  await setTimerState(updated);
  // Only a Pomodoro this device was running (active, or paused and already
  // withdrawn) has anything to withdraw.
  if (state.status === 'active') updateActiveTimerBeacon(updated);
  await timerAlarms.schedule('break-prompt-end', 3 / 60);
  await chrome.alarms.create('badge-tick', { periodInMinutes: 1 / 6 });
  await sendToActiveTab({ type: 'breakPrompt.show', endsAt: promptEndsAt, pomosCount: newCount, pomosGoal: updated.pomosGoal });
  await sendToActiveTab({ type: 'sound.play', event: 'pomo-done' });
  return updated;
}

async function startBreak(): Promise<TimerState> {
  const state = await getTimerState();
  if (state.status !== 'pomo-done') return state;

  const breakDuration = state.pendingBreakDurationSeconds ?? (await getTimerSettings()).shortBreakSeconds;

  await timerAlarms.clear('break-prompt-end');
  await chrome.alarms.clear('badge-tick');

  const updated: TimerState = {
    ...IDLE_TIMER_STATE,
    status: 'break',
    sessionId: state.sessionId,
    taskId: state.taskId,
    taskTitle: state.taskTitle,
    ticketExternalId: state.ticketExternalId,
    breakStartedAt: Date.now(),
    breakDurationSeconds: breakDuration,
    pendingSegment: state.pendingSegment,
    pomosCompletedToday: state.pomosCompletedToday,
    pomosDate: state.pomosDate,
    pomosGoal: state.pomosGoal,
  };

  await setTimerState(updated);
  await timerAlarms.schedule('break-end', breakDuration / 60);
  if (breakDuration > 10) await timerAlarms.schedule('break-countdown', (breakDuration - 10) / 60);
  await chrome.alarms.create('badge-tick', { periodInMinutes: 1 });
  await sendToActiveTab({
    type: 'breakPrompt.breakStarted',
    endsAt: (updated.breakStartedAt ?? Date.now()) + breakDuration * 1000,
    pomosCount: updated.pomosCompletedToday,
    pomosGoal: updated.pomosGoal,
  });
  await sendToActiveTab({ type: 'sound.play', event: 'break-start' });

  return updated;
}

async function snooze(): Promise<TimerState> {
  const state = await getTimerState();

  if (state.status === 'pomo-done') {
    const newEndsAt = (state.breakPromptEndsAt ?? Date.now()) + 5 * 60 * 1000;
    const updated: TimerState = { ...state, breakPromptEndsAt: newEndsAt };
    await timerAlarms.schedule('break-prompt-end', 5);
    await setTimerState(updated);
    await sendToActiveTab({ type: 'breakPrompt.updateEndsAt', endsAt: newEndsAt });
    return updated;
  }

  if (state.status === 'break-done') {
    const newStartsAt = (state.breakPromptEndsAt ?? Date.now()) + 5 * 60 * 1000;
    const updated: TimerState = { ...state, breakPromptEndsAt: newStartsAt };
    await timerAlarms.schedule('pomo-autostart', 5);
    await setTimerState(updated);
    await sendToActiveTab({ type: 'breakPrompt.updateEndsAt', endsAt: newStartsAt });
    return updated;
  }

  return state;
}

async function stopTimer(): Promise<TimerState> {
  await timerAlarms.clearAll();
  await chrome.alarms.clear('badge-tick');
  const dismiss = async () => {
    await closeMiniWindow();
    await sendToActiveTab({ type: 'breakPrompt.hide' });
  };

  const current = await getTimerState();

  // Auto-resume a pomodoro that was paused when a meeting (stopwatch) started
  if (current.pausedPomodoro && current.mode === 'stopwatch') {
    const { remainingSeconds, plannedDurationSeconds } = current.pausedPomodoro;
    if (remainingSeconds > 0) {
      const now = Date.now();
      // Reconstruct pomodoroStartedAt so remaining time is correct
      const pomodoroStartedAt = now - (plannedDurationSeconds - remainingSeconds) * 1000;
      const resumed: TimerState = {
        ...IDLE_TIMER_STATE,
        status: 'active',
        mode: 'pomodoro',
        sessionId: current.sessionId,
        pomodoroStartedAt,
        plannedDurationSeconds,
        pomosCompletedToday: current.pomosCompletedToday,
        pomosDate: current.pomosDate,
        pomosGoal: current.pomosGoal,
      };
      await setTimerState(resumed);
      await timerAlarms.schedule('pomo-end', remainingSeconds / 60);
      await chrome.alarms.create('badge-tick', { periodInMinutes: 1 });
      await dismiss();
      return resumed;
    }
  }

  const reset: TimerState = {
    ...IDLE_TIMER_STATE,
    pomosCompletedToday: current.pomosCompletedToday,
    pomosDate: current.pomosDate,
    pomosGoal: current.pomosGoal,
  };

  await setTimerState(reset);
  await dismiss();
  return reset;
}

async function extendBreak(): Promise<TimerState> {
  const state = await getTimerState();
  if (state.status !== 'break' || !state.breakStartedAt || !state.breakDurationSeconds) return state;

  const newDuration = state.breakDurationSeconds + 5 * 60;
  const elapsed = Math.floor((Date.now() - state.breakStartedAt) / 1000);
  const remaining = Math.max(0, newDuration - elapsed);

  await timerAlarms.schedule('break-end', remaining / 60);

  const newEndsAt = state.breakStartedAt + newDuration * 1000;
  const updated: TimerState = { ...state, breakDurationSeconds: newDuration };
  await setTimerState(updated);
  await sendToActiveTab({ type: 'breakPrompt.updateEndsAt', endsAt: newEndsAt });
  return updated;
}

async function startNextPomo(): Promise<TimerState> {
  const state = await getTimerState();
  if (state.status !== 'break' && state.status !== 'break-done') return state;

  await timerAlarms.clear('break-end', 'pomo-autostart');
  await sendToActiveTab({ type: 'breakPrompt.hide' });

  return startTimerWithBeacon({
    mode: 'pomodoro',
    taskId: state.taskId,
    taskTitle: state.taskTitle,
    ticketId: null,
    ticketExternalId: state.ticketExternalId,
  });
}

async function clearPendingSegment(): Promise<TimerState> {
  const state = await getTimerState();
  const updated: TimerState = { ...state, pendingSegment: null };
  await setTimerState(updated);
  return updated;
}
