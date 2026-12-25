import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';

import { addDays, fieldOptions, initialRecordData, templateFormat } from '@pomodoso/types/plugins';
import { PluginIcon } from '@pomodoso/ui/plugins';

import { db, localDate } from '../../db';
import { addRecord, setDaily } from '../../plugins';
import {
  EMPTY_PROMPT_STATE,
  PROMPT_ARM_MS,
  breakKey,
  earlierDayQuestion,
  hookId,
  localNoon,
  pendingDayEnd,
  pickBreakPrompt,
  promptDay,
  promptHooks,
  type PromptCandidate,
  type PromptState,
} from '@pomodoso/types/plugins';
import { toEngineRecord } from '@pomodoso/types/plugins';
import { isSupported } from './supported';
import { usePluginData } from './usePluginData';

// Plugin questions on Today: the `pomodoro_end` question for the current
// break, else a `day_end` question about yesterday or an earlier day still empty. One card at most, always
// dismissible, never in the timer's way. Lazy-loaded with the plugin engine;
// HomeState renders it only when signed in (signed out, hooks are off).

const STATE_KEY = 'plugin_prompts';

async function readState(): Promise<PromptState> {
  const row = await db.settings.get(STATE_KEY);
  return { ...EMPTY_PROMPT_STATE, ...(row?.value as Partial<PromptState> | undefined) };
}

/** Read-modify-write in one transaction, so two popups can't undo each other. */
async function updateState(change: (s: PromptState) => PromptState): Promise<void> {
  await db.transaction('rw', db.settings, async () => {
    const prev = await readState();
    const next = change(prev);
    if (next !== prev) await db.settings.put({ key: STATE_KEY, value: next });
  });
}

const BREAK_STATUSES = new Set(['pomo-done', 'break']);

export function PluginPrompts({ timerStatus, sessionId, pomosCompletedToday, timezone, weekStart }: {
  timerStatus: string;
  /** The pomodoro session the break follows: what identifies the break. */
  sessionId: string | null;
  pomosCompletedToday: number;
  timezone: string;
  weekStart: number;
}) {
  const plugins = useLiveQuery(() => db.plugins.toArray(), []);
  // Wrapped, so "not read yet" and "no row" differ: a dismissed question must not flash.
  const stateResult = useLiveQuery(async () => ({ row: await db.settings.get(STATE_KEY) }), []);
  const stateRow = stateResult?.row;
  const state: PromptState = { ...EMPTY_PROMPT_STATE, ...(stateRow?.value as Partial<PromptState> | undefined) };
  const today = localDate(timezone);
  const yesterday = addDays(today, -1);
  const inBreak = BREAK_STATUSES.has(timerStatus);
  const key = breakKey(sessionId, today, pomosCompletedToday);

  const usable = useMemo(() => plugins?.filter(isSupported), [plugins]);
  const breakCandidates = useMemo(() => (usable ? promptHooks(usable, 'pomodoro_end') : []), [usable]);
  const dayEndCandidates = useMemo(() => (usable ? promptHooks(usable, 'day_end') : []), [usable]);
  const dayEndPluginIds = dayEndCandidates.map((c) => c.plugin.id).join(',');
  const recordsResult = useLiveQuery(
    async () => ({
      ids: dayEndPluginIds,
      rows: dayEndPluginIds ? (await db.pluginRecords.where('pluginId').anyOf(dayEndPluginIds.split(',')).toArray()).map((r) => ({ pluginId: r.pluginId, record: toEngineRecord(r) })) : [],
    }),
    [dayEndPluginIds],
  );
  // useLiveQuery keeps the previous result while new deps load: with another
  // app's records (or none) an answered day would look open.
  const dayEndRecords = recordsResult?.ids === dayEndPluginIds ? recordsResult.rows : undefined;

  // Keyboard focus follows from a card to the one that replaces it.
  const handoff = useRef(false);
  const wrapper = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!wrapper.current) handoff.current = false;
  });

  // A new break picks its question once; the pick is persisted so reopening
  // the popup shows the same one and the next break rotates.
  useEffect(() => {
    if (!inBreak || breakCandidates.length === 0) return;
    void updateState((s) => pickBreakPrompt(breakCandidates, s, key));
  }, [inBreak, key, breakCandidates]);

  if (!plugins) return null;

  let shown: { candidate: PromptCandidate; day: string; moreDays?: boolean; close: () => Promise<void> } | undefined;
  const pick = inBreak && state.break?.key === key && !state.break.done ? state.break.hook : null;
  const breakCandidate = pick ? breakCandidates.find((c) => hookId(c.plugin.id, c.index) === pick) : undefined;
  if (breakCandidate) {
    shown = {
      candidate: breakCandidate,
      day: today,
      close: () => updateState((s) => (s.break?.key === key ? { ...s, break: { ...s.break, done: true } } : s)),
    };
  } else if (stateResult && dayEndRecords) {
    const pending = pendingDayEnd(dayEndCandidates, state, yesterday, (id) => dayEndRecords.filter((r) => r.pluginId === id).map((r) => r.record));
    if (pending) {
      const id = hookId(pending.candidate.plugin.id, pending.candidate.index);
      shown = { ...pending, close: () => updateState((s) => ({ ...s, dayEnd: { ...s.dayEnd, [id]: yesterday } })) };
    }
  }
  if (!shown) return null;
  return (
    <div ref={wrapper} style={{ padding: '10px 14px 0' }}>
      <PromptCard key={`${hookId(shown.candidate.plugin.id, shown.candidate.index)}@${shown.day}`} {...shown} today={today} timezone={timezone} weekStart={weekStart} handoff={handoff} />
    </div>
  );
}

function PromptCard({ candidate, day, moreDays, today, timezone, weekStart, close, handoff }: {
  candidate: PromptCandidate;
  day: string;
  moreDays?: boolean;
  today: string;
  timezone: string;
  weekStart: number;
  close: () => Promise<void>;
  handoff: MutableRefObject<boolean>;
}) {
  const { plugin, hook } = candidate;
  const { evaluator } = usePluginData(plugin, timezone, weekStart);
  // One answer per question: controls lock on the first click until the card
  // goes away, and unlock only if the write failed. The ref is synchronous:
  // two clicks can land before a re-render.
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const shownAt = useRef(performance.now());
  const root = useRef<HTMLDivElement | null>(null);
  const hasFocus = () => Boolean(root.current?.contains(document.activeElement));
  // Replaced without a click (sync, a new day) while focused.
  useLayoutEffect(() => () => { if (hasFocus()) handoff.current = true; }, []);
  // Stable, so it runs when the card appears, not on every render: the card
  // being replaced must not take its own handoff.
  const attach = useCallback((el: HTMLDivElement | null) => {
    root.current = el;
    if (!el || !handoff.current) return;
    handoff.current = false;
    // Only if focus is nowhere: not if the user has moved on.
    if (document.activeElement === null || document.activeElement === document.body) el.focus();
  }, [handoff]);
  if (!evaluator) return null;
  const env = { timezone, weekStart };
  const now = new Date().toISOString();
  // The file's `ask` is written about yesterday; earlier days get their own text.
  const earlier = day < addDays(today, -1);
  const question = earlier ? earlierDayQuestion(candidate, day) : evaluator.template(hook.ask, templateFormat(plugin.manifest, now));
  const settle = async (work: () => Promise<unknown>) => {
    if (lock.current || performance.now() - shownAt.current < PROMPT_ARM_MS) return;
    lock.current = true;
    // Read before the buttons are disabled, which drops their focus.
    handoff.current = hasFocus();
    setBusy(true);
    try {
      await work();
    } catch (e) {
      lock.current = false;
      handoff.current = false;
      setBusy(false);
      throw e;
    }
  };
  const dismiss = () => void settle(close);
  const dismissLabel = moreDays ? 'Dismiss all pending days' : 'Dismiss';
  // A yes about yesterday is an event of yesterday (its local noon), not of now.
  const occurredAt = day === today ? undefined : localNoon(day, timezone);

  let actions: React.ReactNode = null;
  if (hook.yes) {
    const yes = hook.yes;
    const c = plugin.manifest.collections.find((x) => x.key === yes.add);
    actions = (
      <>
        <button type="button" disabled={busy} onClick={dismiss} style={chip(false)}>No</button>
        {c ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void settle(async () => {
              await addRecord(plugin, c.key, initialRecordData(c, resolveSet(yes.set, (v) => evaluator.value(v))), env, occurredAt ? { occurredAt } : {});
              await close();
            })}
            style={chip(true)}
          >
            Yes
          </button>
        ) : null}
      </>
    );
  } else if (hook.pick) {
    const p = hook.pick;
    const c = plugin.manifest.collections.find((x) => x.key === p.collection);
    const field = c?.fields.find((f) => f.key === p.field);
    if (c && field) {
      actions = fieldOptions(c.key, field, plugin.settings).map((o) => (
        <button key={o.value} type="button" disabled={busy} onClick={() => void settle(async () => {
          await setDaily(plugin, c.key, day, { [field.key]: o.value }, env);
          // A day_end answer is its record: closing would also close the days before it.
          if (day === today) await close();
        })} style={chip(false, o.color)}>
          {o.color ? <span style={{ width: 8, height: 8, borderRadius: 2, background: o.color, marginRight: 5 }} /> : null}
          {o.label}
        </button>
      ));
    }
  }

  return (
    <div
      ref={attach}
      tabIndex={-1}
      role="group"
      aria-label={`${plugin.manifest.name} asks${day === today ? '' : ` about ${promptDay(day)}`}`}
      style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <PluginIcon icon={plugin.manifest.icon} name={plugin.manifest.name} size={22} />
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: 'block', fontSize: 10, color: 'var(--color-text-faint)' }}>
            {plugin.manifest.name}
            {day === today ? '' : ` · ${earlier ? promptDay(day) : 'yesterday'}`}
          </span>
          <span style={{ display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--color-text)' }}>{question}</span>
        </span>
        <button type="button" aria-label={dismissLabel} title={dismissLabel} disabled={busy} onClick={dismiss} style={{ border: 'none', background: 'none', cursor: 'pointer', color: 'var(--color-text-faint)', fontSize: 14 }}>
          ×
        </button>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, justifyContent: hook.yes ? 'flex-end' : 'flex-start' }}>{actions}</div>
    </div>
  );
}

function resolveSet(set: Record<string, unknown> | undefined, value: (ref: string) => unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(set ?? {})) {
    const r = typeof v === 'string' && v.startsWith('$') ? value(v) : v;
    if (r !== null && r !== undefined) out[k] = r;
  }
  return out;
}

function chip(primary: boolean, color?: string): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    padding: '4px 10px',
    fontSize: 11,
    fontWeight: 600,
    fontFamily: 'inherit',
    borderRadius: 'var(--radius-sm)',
    cursor: 'pointer',
    border: `1px solid ${primary ? 'var(--color-accent)' : (color ?? 'var(--color-border)')}`,
    background: primary ? 'var(--color-accent)' : 'transparent',
    color: primary ? '#fff' : 'var(--color-text)',
  };
}
