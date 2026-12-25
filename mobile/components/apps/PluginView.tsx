import {
  addDays,
  fieldLabel,
  fieldOptions,
  formatStat,
  initialRecordData,
  localDayOf,
  positionChanges,
  recordTitle,
  refChoices,
  sortRecords,
  recordSortValue,
  templateFormat,
  timerFields,
  POSITION_KEY,
  type PluginBlock,
  type PluginCollection,
  type PluginEvaluator,
  type FieldChoice,
  type FieldChoices,
  type PluginManifest,
  type PluginRecord,
  type PluginValue,
  type PluginView as PluginViewSpec,
  type SeriesPoint,
  type Where,
} from '@pomodoso/types/plugins';
import { Ionicons } from '@expo/vector-icons';
import { useMemo, useState, type ReactNode } from 'react';
import { Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { colors } from '@/constants/theme';
import { useLargeText } from '@/hooks/useLargeText';

import { BreakdownBars, Button, Chip, DotGrid, DotRing, Legend, progressUnits, SeriesChart, ui, YearGrid } from './primitives';
import { RecordForm } from './RecordForm';
import { RecordClocks, TimerButton, type PluginTimer } from './TimerButton';

// The native counterpart of @pomodoso/ui's PluginView: one view of an app,
// its blocks top to bottom. The logic is the web renderer's, line for line
// where it can be, so an app behaves the same everywhere; only the drawing
// differs. Kept in step with shared/ui/src/plugins/PluginView.tsx: a block
// added there needs its case here.

export interface PluginActions {
  add(collection: string, data: Record<string, unknown>, opts?: { occurredAt?: string | undefined }): void | Promise<unknown>;
  setDay(collection: string, day: string, data: Record<string, unknown>): void | Promise<unknown>;
  update(record: PluginRecord, data: Record<string, unknown>, opts?: { occurredAt?: string | undefined }): void | Promise<unknown>;
  remove(record: PluginRecord): void | Promise<unknown>;
  openUrl(url: string): void;
}

export interface PluginEnv {
  manifest: PluginManifest;
  settings: Record<string, unknown>;
  evaluator: PluginEvaluator;
  today: string;
  now: string;
  timeZone: string;
  weekStart: number;
  /** Signed out: everything shows, nothing writes. */
  readOnly: boolean;
  actions: PluginActions;
  openRecord?: ((viewId: string, recordId: string) => void) | undefined;
  tasks?: { list(): FieldChoice[]; title(id: string): string | undefined } | undefined;
  /** The clock of `timer: true` fields. */
  timer?: PluginTimer | undefined;
}

type Editing =
  | { mode: 'new'; collection: PluginCollection; initial: Record<string, unknown>; title: string }
  | { mode: 'edit'; collection: PluginCollection; record: PluginRecord }
  | { mode: 'day'; collection: PluginCollection; day: string; record: PluginRecord | undefined };

type TagFilters = Record<string, Record<string, string | null>>;

interface BlockCtx extends PluginEnv {
  collection(key: string): PluginCollection | undefined;
  resolve(v: unknown): unknown;
  stat(v: PluginValue, format?: Parameters<typeof formatStat>[1]): string;
  text(label: string): string;
  tagFilters: TagFilters;
  setTagFilter(collection: string, field: string, tag: string | null): void;
  filtered(collection: string, where?: Parameters<PluginEvaluator['records']>[1]): PluginRecord[];
  edit(e: Editing): void;
  choices: FieldChoices;
  /** Inner width of a card, for charts and grids. */
  width: number;
  /** The same writes, for taps that don't wait on them: a failure has already
   *  been shown (the actions alert), so it's swallowed rather than left as an
   *  unhandled rejection. Forms await `actions` instead, to keep their draft. */
  fire: { [K in Exclude<keyof PluginActions, 'openUrl'>]: (...args: Parameters<PluginActions[K]>) => void };
}

function swallow(r: void | Promise<unknown>): void {
  if (r instanceof Promise) r.catch(() => {});
}

export function PluginView({ env: outer, view, record }: { env: PluginEnv; view: PluginViewSpec; record?: string | undefined }): React.JSX.Element {
  const [tagFilters, setTagFilters] = useState<TagFilters>({});
  const [editing, setEditing] = useState<Editing | null>(null);
  const { width: screen } = useWindowDimensions();
  const collections = useMemo(() => new Map(outer.manifest.collections.map(c => [c.key, c])), [outer.manifest]);
  const evaluator = useMemo(() => (record ? outer.evaluator.forRecord(record) : outer.evaluator), [outer.evaluator, record]);
  const env: PluginEnv = { ...outer, evaluator };

  const ctx: BlockCtx = {
    ...env,
    // Screen padding (20 each side) and card padding (14 each side).
    width: Math.max(160, screen - 40 - 28),
    fire: {
      add: (...a) => swallow(env.actions.add(...a)),
      setDay: (...a) => swallow(env.actions.setDay(...a)),
      update: (...a) => swallow(env.actions.update(...a)),
      remove: (...a) => swallow(env.actions.remove(...a)),
    },
    collection: key => collections.get(key),
    resolve: v => (typeof v === 'string' && v.startsWith('$') ? env.evaluator.value(v) : v),
    stat: (v, format) => formatStat(v, format, env.now),
    text: label => env.evaluator.template(label, templateFormat(env.manifest, env.now)),
    tagFilters,
    setTagFilter: (c, field, tag) => setTagFilters(s => ({ ...s, [c]: { ...s[c], [field]: tag } })),
    filtered: (c, where) => {
      const rows = env.evaluator.records(c, where);
      const spec = collections.get(c);
      const active = Object.entries(tagFilters[c] ?? {}).filter((e): e is [string, string] => e[1] !== null);
      if (!spec || active.length === 0) return rows;
      return rows.filter(r => active.every(([field, tag]) => valuesOf(recordValue(spec, r, field)).includes(tag)));
    },
    edit: e => {
      if (!env.readOnly) setEditing(e);
    },
    choices: (f, linked) => f.type === 'task' ? env.tasks?.list() : refChoices(env.manifest, env.evaluator, f, linked),
  };

  return (
    <View style={{ gap: 12 }}>
      {record ? <RecordScreenClocks id={record} ctx={ctx} /> : null}
      {view.blocks.map((b, i) => (
        <Block key={i} block={b} ctx={ctx} />
      ))}
      <EditSheet editing={editing} ctx={ctx} onClose={() => setEditing(null)} />
    </View>
  );
}

const recordValue = recordSortValue;

function RecordScreenClocks({ id, ctx }: { id: string; ctx: BlockCtx }): React.JSX.Element | null {
  for (const c of ctx.manifest.collections) {
    if (timerFields(c).length === 0) continue;
    const r = ctx.evaluator.records(c.key).find(x => x.id === id);
    if (r) return <RecordClocks name={recordTitle(ctx.manifest, r)} collection={c} record={r} timer={ctx.timer} readOnly={ctx.readOnly} />;
  }
  return null;
}

function valuesOf(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  return typeof v === 'string' && v !== '' ? [v] : [];
}

function fullDay(c: PluginCollection, data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(c.fields.map(f => [f.key, data[f.key] ?? null]));
}

function resolveMap(ctx: BlockCtx, map: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(map ?? {})) {
    const r = ctx.resolve(v);
    if (r !== null && r !== undefined) out[k] = r;
  }
  return out;
}

function num(v: PluginValue): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

export function progressStyleOf(v: unknown): 'bar' | 'ring' | 'dots' {
  return v === 'ring' || v === 'dots' ? v : 'bar';
}

export function latestToday(records: readonly PluginRecord[], today: string, timeZone: string): PluginRecord | undefined {
  let best: PluginRecord | undefined;
  for (const r of records) {
    if (!r.occurred_at || localDayOf(r.occurred_at, timeZone) !== today) continue;
    if (!best || r.occurred_at > best.occurred_at!) best = r;
  }
  return best;
}

function Block({ block: b, ctx }: { block: PluginBlock; ctx: BlockCtx }): ReactNode {
  switch (b.type) {
    case 'counter-button': {
      const c = ctx.collection(b.adds);
      if (!c) return null;
      const initial = initialRecordData(c, resolveMap(ctx, b.set));
      const add = (
        <Button
          kind="primary"
          label={`+ ${ctx.text(b.label)}`}
          disabled={ctx.readOnly}
          style={{ flex: 1, paddingVertical: 14 }}
          textStyle={{ fontSize: 16 }}
          accessibilityLabel={ctx.text(b.label)}
          onPress={() => (b.details === 'form' ? ctx.edit({ mode: 'new', collection: c, initial, title: ctx.text(b.label) }) : ctx.fire.add(c.key, initial))}
        />
      );
      if (!b.subtract) return add;
      const last = latestToday(ctx.evaluator.records(c.key), ctx.today, ctx.timeZone);
      return (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {add}
          <Button kind="secondary" label="−" accessibilityLabel={`Remove the last one: ${ctx.text(b.label)}`} disabled={ctx.readOnly || !last} style={{ paddingHorizontal: 20 }} textStyle={{ fontSize: 18 }} onPress={() => last && ctx.fire.remove(last)} />
        </View>
      );
    }

    case 'add-button': {
      const c = ctx.collection(b.adds);
      if (!c) return null;
      return (
        <Button
          kind="secondary"
          label={`+ ${ctx.text(b.label)}`}
          accessibilityLabel={ctx.text(b.label)}
          disabled={ctx.readOnly}
          onPress={() => ctx.edit({ mode: 'new', collection: c, initial: initialRecordData(c, resolveMap(ctx, b.prefill)), title: ctx.text(b.label) })}
        />
      );
    }

    case 'form':
      return <InlineForm collectionKey={b.collection} ctx={ctx} />;

    case 'stat':
      return (
        <View style={ui.card}>
          <Text style={ui.label}>{ctx.text(b.label)}</Text>
          <Text style={s.big}>{ctx.stat(ctx.evaluator.value(b.value), b.format)}</Text>
        </View>
      );

    case 'stat-row':
      return (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {b.items.map((it, i) => (
            <View key={i} style={[ui.card, { flex: 1, paddingHorizontal: 10, paddingVertical: 10 }]}>
              <Text style={[ui.label, { fontSize: 11 }]} numberOfLines={2}>{ctx.text(it.label)}</Text>
              <Text style={s.medium}>{ctx.stat(ctx.evaluator.value(it.value), it.format)}</Text>
            </View>
          ))}
        </View>
      );

    case 'progress': {
      const v = num(ctx.evaluator.value(b.value)) ?? 0;
      const max = num(ctx.evaluator.value(b.max));
      const pct = max && max > 0 ? Math.max(0, Math.min(100, (v / max) * 100)) : v > 0 ? 100 : 0;
      const over = max !== undefined && v > max;
      const reached = max !== undefined && v >= max;
      const color = b.invert ? (over ? colors.accent : colors.success) : reached ? colors.success : colors.accent;
      const style = progressStyleOf(ctx.resolve(b.style));
      const alone = b.format === 'share' || b.format === 'percent';
      const label = b.label !== undefined ? ctx.text(b.label) : b.invert ? 'Today' : 'Progress';
      const headline = b.format === 'share' && max ? ctx.stat(v / max, 'share') : ctx.stat(v, b.format);
      const numbers = (
        <Text style={{ fontSize: 15, fontWeight: '700', color: over && b.invert ? colors.accent : colors.text }}>
          {headline}
          {alone ? null : <Text style={{ fontWeight: '400', color: colors.textSecondary }}> / {max === undefined ? '—' : ctx.stat(max, b.format)}</Text>}
        </Text>
      );
      if (style === 'ring') {
        return (
          <View style={[ui.card, { alignItems: 'center', gap: 6 }]}>
            <DotRing fraction={pct / 100} units={progressUnits(max, 120, 60)} size={170}>
              <Text style={{ fontSize: 22, fontWeight: '700', color: colors.text }}>{alone ? headline : `${Math.round(pct)}%`}</Text>
              <Text style={[ui.label, { fontSize: 11 }]}>{label}</Text>
            </DotRing>
            {alone ? null : numbers}
          </View>
        );
      }
      return (
        <View style={ui.card}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <Text style={ui.label}>{label}</Text>
            {numbers}
          </View>
          {style === 'dots' ? (
            <View style={{ marginTop: 10 }}>
              <DotGrid fraction={pct / 100} units={progressUnits(max, 400, 100)} width={ctx.width} />
            </View>
          ) : (
            <View style={s.track}>
              <View style={{ height: '100%', width: `${pct}%`, backgroundColor: color }} />
            </View>
          )}
        </View>
      );
    }

    case 'chart': {
      const series = ctx.evaluator.value(b.series);
      const reference = b.reference === undefined ? undefined : num(ctx.evaluator.value(b.reference));
      return (
        <View style={ui.card}>
          {b.label ? <Text style={[ui.label, { marginBottom: 6 }]}>{ctx.text(b.label)}</Text> : null}
          <SeriesChart
            kind={b.kind}
            group={'group' in b.series && b.series.group ? b.series.group : 'day'}
            series={Array.isArray(series) ? (series as SeriesPoint[]) : []}
            reference={reference}
            width={ctx.width}
          />
        </View>
      );
    }

    case 'list':
      return <ListBlock block={b} ctx={ctx} />;

    case 'tag-filter': {
      const c = ctx.collection(b.collection);
      if (!c) return null;
      const all = new Set<string>();
      for (const r of ctx.evaluator.records(b.collection)) for (const t of valuesOf(recordValue(c, r, b.field))) all.add(t);
      if (all.size === 0) return null;
      const current = ctx.tagFilters[b.collection]?.[b.field] ?? null;
      const pick = (tag: string | null) => ctx.setTagFilter(b.collection, b.field, tag);
      return (
        <View style={s.wrapRow}>
          <Chip label="All" on={current === null} onPress={() => pick(null)} />
          {[...all].sort().map(t => (
            <Chip key={t} label={t} on={current === t} onPress={() => pick(current === t ? null : t)} />
          ))}
        </View>
      );
    }

    case 'board':
      return <BoardBlock block={b} ctx={ctx} />;

    case 'year-grid': {
      const c = ctx.collection(b.collection);
      if (!c) return null;
      const field = b.color_by ? c.fields.find(f => f.key === b.color_by) : undefined;
      const options = field ? fieldOptions(c.key, field, ctx.settings) : [];
      const colorMap = new Map(options.map(o => [o.value, o.color]));
      const dayOfRecord = (r: PluginRecord) => (c.kind === 'daily' ? r.day : r.occurred_at ? localDayOf(r.occurred_at, ctx.timeZone) : undefined);
      const byDay = new Map<string, PluginRecord>();
      for (const r of ctx.evaluator.records(c.key)) {
        const d = dayOfRecord(r);
        if (d) byDay.set(d, r);
      }
      const year = Number(ctx.today.slice(0, 4));
      return (
        <View style={ui.card}>
          <Text style={[ui.label, { marginBottom: 8 }]}>{year}</Text>
          <YearGrid
            year={year}
            weekStart={ctx.weekStart}
            today={ctx.today}
            width={ctx.width}
            colorOf={day => {
              const r = byDay.get(day);
              if (!r) return undefined;
              if (!b.color_by) return colors.accent;
              return colorMap.get(String(recordValue(c, r, b.color_by))) ?? colors.accent;
            }}
            onPick={
              c.kind === 'daily' && !ctx.readOnly
                ? day => ctx.edit({ mode: 'day', collection: c, day, record: byDay.get(day) })
                : undefined
            }
          />
          {b.legend && options.length > 0 ? (
            <View style={{ marginTop: 10 }}>
              <Legend options={options} />
            </View>
          ) : null}
        </View>
      );
    }

    case 'day-picker':
      return <DayPicker block={b} ctx={ctx} />;

    case 'breakdown': {
      const c = ctx.collection(b.collection);
      const field = c?.fields.find(f => f.key === b.field);
      if (!c || !field) return null;
      const options =
        field.type === 'tags'
          ? [...new Set(ctx.evaluator.records(c.key).flatMap(r => valuesOf(recordValue(c, r, field.key))))].sort().map(t => ({ value: t, label: t }))
          : fieldOptions(c.key, field, ctx.settings);
      const rows = options.map(option => ({
        option,
        count: num(ctx.evaluator.value({ count: c.key, where: { [field.key]: option.value }, ...(b.range ? { range: b.range } : {}) })) ?? 0,
      }));
      return (
        <View style={ui.card}>
          <Text style={[ui.label, { marginBottom: 10 }]}>{fieldLabel(field)}</Text>
          <BreakdownBars rows={rows} />
        </View>
      );
    }

    case 'text':
      return <Text style={s.text}>{ctx.text(b.text)}</Text>;
  }
}

// ─── Blocks with state ───────────────────────────────────────────────────────

function InlineForm({ collectionKey, ctx }: { collectionKey: string; ctx: BlockCtx }): React.JSX.Element | null {
  const [round, setRound] = useState(0);
  const [saved, setSaved] = useState(false);
  const c = ctx.collection(collectionKey);
  if (!c) return null;
  const todays = c.kind === 'daily' ? ctx.evaluator.records(c.key).find(r => r.day === ctx.today) : undefined;
  return (
    <View style={ui.card}>
      <RecordForm
        choices={ctx.choices}
        key={`${round}:${todays?.id ?? ''}:${todays?.updated_at ?? ''}`}
        collection={c}
        settings={ctx.settings}
        initial={initialRecordData(c, todays?.data)}
        saved={todays?.data}
        submitLabel={saved ? 'Saved ✓' : 'Save'}
        disabled={ctx.readOnly}
        onSubmit={async (data, occurredAt) => {
          if (c.kind === 'daily') await ctx.actions.setDay(c.key, ctx.today, fullDay(c, data));
          else await ctx.actions.add(c.key, data, occurredAt ? { occurredAt } : undefined);
          setRound(n => n + 1);
          setSaved(true);
          setTimeout(() => setSaved(false), 1500);
        }}
      />
    </View>
  );
}

function displayValue(ctx: BlockCtx, c: PluginCollection, key: string, r: PluginRecord): string {
  const f = c.fields.find(x => x.key === key);
  const v = recordValue(c, r, key);
  if (v === undefined || v === null || v === '') return '';
  if (f && (f.type === 'select' || f.type === 'multiselect')) {
    const labels = new Map(fieldOptions(c.key, f, ctx.settings).map(o => [o.value, o.label]));
    return (Array.isArray(v) ? v : [v]).map(x => labels.get(String(x)) ?? String(x)).join(', ');
  }
  if (f?.type === 'rating' && typeof v === 'number') return '★'.repeat(Math.max(0, Math.min(10, Math.round(v))));
  if (f?.type === 'duration') return ctx.stat(v as PluginValue, 'duration');
  if (f?.type === 'date') return ctx.stat(v as PluginValue, 'date');
  if (f?.type === 'boolean') return v ? fieldLabel(f) : '';
  if (f?.type === 'task') return ctx.tasks ? ctx.tasks.title(String(v)) ?? 'Task deleted' : 'Linked task';
  if (f?.type === 'ref') {
    const target = f.collection ? ctx.evaluator.records(f.collection).find(x => x.id === v) : undefined;
    return target ? recordTitle(ctx.manifest, target) : 'Deleted';
  }
  return ctx.stat(v as PluginValue);
}

/**
 * Puts `r` at `index` of `list` (shown order, `r` left out) in a manual
 * order, writing the positions that change; `set` goes on `r` too (a board
 * card's new column).
 */
function reorder(ctx: BlockCtx, list: PluginRecord[], r: PluginRecord, index: number, set: Record<string, unknown> = {}): void {
  const byId = new Map(list.map(x => [x.id, x]));
  byId.set(r.id, r);
  for (const ch of positionChanges(list, r.id, index)) {
    const x = byId.get(ch.id);
    if (x) ctx.fire.update(x, { ...x.data, ...(x.id === r.id ? set : {}), [POSITION_KEY]: ch.position });
  }
}

/** Move mode of a manual order: what's moving, and the Done that ends it. */
function MovingBar({ onDone }: { onDone: () => void }): React.JSX.Element {
  return (
    <View style={s.movingBar}>
      <Text style={s.movingHint}>Move it with ↑ ↓, or tap another to pick it</Text>
      <Pressable accessibilityRole="button" style={s.done} onPress={onDone} hitSlop={6} accessibilityLabel="Done moving">
        <Ionicons name="checkmark" size={12} color={colors.accent} />
        <Text style={s.doneText}>Done</Text>
      </Pressable>
    </View>
  );
}

/** ↑ ↓ on the picked row of a manual order. */
function UpDown({ name, up, down }: { name: string; up: (() => void) | undefined; down: (() => void) | undefined }): React.JSX.Element {
  const arrow = (icon: 'chevron-up' | 'chevron-down', label: string, f: (() => void) | undefined) => (
    <Pressable accessibilityRole="button" style={[s.move, !f && { opacity: 0.3 }]} onPress={f} disabled={!f} hitSlop={4} accessibilityLabel={label}>
      <Ionicons name={icon} size={15} color={colors.textSecondary} />
    </Pressable>
  );
  return (
    <View style={{ flexDirection: 'row', gap: 4 }}>
      {arrow('chevron-up', `Move ${name} up`, up)}
      {arrow('chevron-down', `Move ${name} down`, down)}
    </View>
  );
}

function ListBlock({ block: b, ctx }: { block: Extract<PluginBlock, { type: 'list' }>; ctx: BlockCtx }): React.JSX.Element | null {
  // `sort: manual`: long-press a row to move it, with ↑ ↓.
  const largeText = useLargeText();
  const [moving, setMoving] = useState<string | null>(null);
  const c = ctx.collection(b.collection);
  if (!c) return null;
  const rows = sortRecords(c, ctx.filtered(c.key, b.filter), b.sort);
  if (rows.length === 0) return <Text style={ui.empty}>Nothing here yet.</Text>;
  const canMove = b.sort === 'manual' && !ctx.readOnly && rows.length > 1;
  const isMoving = canMove && moving !== null && rows.some(r => r.id === moving);
  const moveTo = (r: PluginRecord, index: number) => reorder(ctx, rows.filter(x => x.id !== r.id), r, index);
  return (
    <View style={{ gap: 6 }}>
      {isMoving ? <MovingBar onDone={() => setMoving(null)} /> : null}
      <View style={s.list}>
        {rows.map((r, i) => {
          const url = b.open ? recordValue(c, r, b.open) : undefined;
          const primary = displayValue(ctx, c, b.primary, r) || 'Untitled';
          const secondary = (b.secondary ?? []).map(k => displayValue(ctx, c, k, r)).filter(Boolean).join(' · ');
          const picked = isMoving && moving === r.id;
          const onTitle = isMoving
            ? () => setMoving(r.id)
            : typeof url === 'string' && url
              ? () => ctx.actions.openUrl(url)
              : b.opens && ctx.openRecord
                ? () => ctx.openRecord!(b.opens!, r.id)
                : undefined;
          return (
            <View key={r.id} style={[s.listRow, largeText && { flexWrap: 'wrap' }, i > 0 && s.listDivider, picked && s.picked]}>
              <Pressable
                accessibilityRole="button"
                style={largeText ? { flexBasis: '100%' } : { flex: 1 }}
                disabled={!onTitle && !canMove}
                onPress={onTitle}
                onLongPress={canMove ? () => setMoving(r.id) : undefined}
                accessibilityLabel={[primary, secondary].filter(Boolean).join(', ')}
                accessibilityActions={canMove ? [{ name: 'move', label: 'Move' }] : undefined}
                onAccessibilityAction={e => { if (e.nativeEvent.actionName === 'move') setMoving(r.id); }}
              >
                <Text style={[s.listTitle, typeof url === 'string' && url ? { color: colors.info } : null]} numberOfLines={largeText ? 4 : 1}>
                  {primary}
                  {b.opens && ctx.openRecord && !(typeof url === 'string' && url) ? <Text style={{ color: colors.textTertiary }}> ›</Text> : null}
                </Text>
                {secondary ? <Text style={s.listMeta} numberOfLines={largeText ? 4 : 1}>{secondary}</Text> : null}
              </Pressable>
              {isMoving ? null : <RecordClocks name={primary} collection={c} record={r} timer={ctx.timer} readOnly={ctx.readOnly} />}
              {picked ? (
                <UpDown name={primary} up={i > 0 ? () => moveTo(r, i - 1) : undefined} down={i < rows.length - 1 ? () => moveTo(r, i + 1) : undefined} />
              ) : isMoving ? null : (
                <>
                  {b.swipe && !ctx.readOnly ? (
                    <Chip label={b.swipe.label !== undefined ? ctx.text(b.swipe.label) : 'Done'} accessibilityLabel={`${b.swipe.label !== undefined ? ctx.text(b.swipe.label) : 'Done'}: ${primary}`} on={false} onPress={() => ctx.fire.update(r, { ...r.data, ...resolveMap(ctx, b.swipe!.set) })} />
                  ) : null}
                  {!ctx.readOnly ? <EditButton label={`Edit ${primary}`} onPress={() => ctx.edit({ mode: 'edit', collection: c, record: r })} /> : null}
                </>
              )}
            </View>
          );
        })}
      </View>
    </View>
  );
}

function filterFills(ctx: BlockCtx, filter: Where | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(filter ?? {})) {
    if (v === null || typeof v === 'object') continue;
    const r = ctx.resolve(v);
    if (r !== null && r !== undefined) out[k] = r;
  }
  return out;
}

/**
 * A board on a phone: the columns stacked, each card with ‹ › to move it to
 * the previous or next column. In a manual order, long-press a card to move it
 * up and down its column with ↑ ↓.
 */
function BoardBlock({ block: b, ctx }: { block: Extract<PluginBlock, { type: 'board' }>; ctx: BlockCtx }): React.JSX.Element | null {
  const [moving, setMoving] = useState<string | null>(null);
  const c = ctx.collection(b.collection);
  const groupField = c?.fields.find(f => f.key === b.group_by);
  if (!c || !groupField) return null;
  const rows = sortRecords(c, ctx.filtered(c.key, b.filter), b.sort);
  const groups = fieldOptions(c.key, groupField, ctx.settings);
  const manual = b.sort === 'manual';
  const canMove = manual && !ctx.readOnly;
  const isMoving = canMove && moving !== null && rows.some(r => r.id === moving);
  const columnOf = (value: string) => rows.filter(r => recordValue(c, r, groupField.key) === value);

  const tap = (r: PluginRecord) => (b.opens && ctx.openRecord ? ctx.openRecord(b.opens, r.id) : ctx.edit({ mode: 'edit', collection: c, record: r }));
  /** To column `to`; in a manual order at `index` of it (the top by default). */
  const move = (r: PluginRecord, to: string, index = 0) => {
    const set = recordValue(c, r, groupField.key) !== to ? { [groupField.key]: to } : {};
    if (manual) reorder(ctx, columnOf(to).filter(x => x.id !== r.id), r, index, set);
    else if (Object.keys(set).length > 0) ctx.fire.update(r, { ...r.data, ...set });
  };
  const addTo = (group: string) =>
    ctx.edit({ mode: 'new', collection: c, title: `Add to ${groups.find(g => g.value === group)?.label ?? group}`, initial: initialRecordData(c, { ...filterFills(ctx, b.filter), [groupField.key]: group }) });

  return (
    <View style={{ gap: 14 }}>
      {isMoving ? <MovingBar onDone={() => setMoving(null)} /> : null}
      {groups.map((g, gi) => {
        const cards = columnOf(g.value);
        return (
          <View key={g.value} style={{ gap: 6 }}>
            <View style={s.groupHeader}>
              {g.color ? <View style={{ width: 9, height: 9, borderRadius: 2, backgroundColor: g.color }} /> : null}
              <Text style={ui.label}>{g.label}</Text>
              <Text style={{ fontSize: 12, color: colors.textTertiary }}>{cards.length}</Text>
              <View style={{ flex: 1 }} />
              {!ctx.readOnly && !isMoving ? (
                <Pressable accessibilityRole="button" onPress={() => addTo(g.value)} hitSlop={8} accessibilityLabel={`Add to ${g.label}`}>
                  <Text style={{ fontSize: 13, color: colors.accent, fontWeight: '600' }}>+ Add</Text>
                </Pressable>
              ) : null}
            </View>
            {cards.map((r, i) => {
              const image = b.card.image ? recordValue(c, r, b.card.image) : undefined;
              const subtitle = b.card.subtitle ? displayValue(ctx, c, b.card.subtitle, r) : '';
              const badge = b.card.badge ? displayValue(ctx, c, b.card.badge, r) : '';
              const picked = isMoving && moving === r.id;
              const title = displayValue(ctx, c, b.card.title, r) || 'Untitled';
              const tappable = !(ctx.readOnly && !(b.opens && ctx.openRecord));
              const press = () => (isMoving ? setMoving(r.id) : tap(r));
              return (
                <Pressable
                  key={r.id}
                  // The card holds the move buttons, so for VoiceOver the title stands for it.
                  accessible={false}
                  style={[ui.card, s.boardCard, picked && s.pickedCard]}
                  onPress={press}
                  onLongPress={canMove ? () => setMoving(r.id) : undefined}
                  disabled={ctx.readOnly && !(b.opens && ctx.openRecord)}
                >
                  {typeof image === 'string' && /^https:\/\//.test(image) ? <Image source={{ uri: image }} style={s.cover} /> : null}
                  <View style={{ flex: 1 }}>
                    {/* No onPress on the text: touches, long-press included, stay the card's. */}
                    <View
                      accessible
                      accessibilityRole={tappable ? 'button' : 'text'}
                      accessibilityLabel={title}
                      onAccessibilityTap={tappable ? press : undefined}
                      accessibilityActions={canMove ? [{ name: 'move', label: 'Move' }] : undefined}
                      onAccessibilityAction={e => { if (e.nativeEvent.actionName === 'move') setMoving(r.id); }}
                    >
                      <Text style={s.listTitle} numberOfLines={2}>{title}</Text>
                    </View>
                    {subtitle ? <Text style={s.listMeta}>{subtitle}</Text> : null}
                    {isMoving ? null : <RecordClocks name={title} collection={c} record={r} timer={ctx.timer} readOnly={ctx.readOnly} />}
                  </View>
                  {badge ? <Text style={{ fontSize: 12, color: colors.warning }}>{badge}</Text> : null}
                  {picked ? (
                    <UpDown name={title} up={i > 0 ? () => move(r, g.value, i - 1) : undefined} down={i < cards.length - 1 ? () => move(r, g.value, i + 1) : undefined} />
                  ) : null}
                  {!ctx.readOnly && (!isMoving || picked) ? (
                    <View style={{ flexDirection: 'row', gap: 4 }}>
                      <MoveButton name={title} glyph="‹" to={groups[gi - 1]} onMove={to => move(r, to)} />
                      <MoveButton name={title} glyph="›" to={groups[gi + 1]} onMove={to => move(r, to)} />
                    </View>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        );
      })}
      {rows.length === 0 ? <Text style={ui.empty}>Nothing here yet.</Text> : null}
    </View>
  );
}

function MoveButton({ name, glyph, to, onMove }: { name: string; glyph: string; to: { value: string; label: string } | undefined; onMove: (to: string) => void }): React.JSX.Element {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={!to}
      onPress={() => to && onMove(to.value)}
      hitSlop={4}
      accessibilityLabel={to ? `Move ${name} to ${to.label}` : undefined}
      style={[s.move, !to && { opacity: 0.25 }]}
    >
      <Text style={{ fontSize: 16, color: colors.textSecondary }}>{glyph}</Text>
    </Pressable>
  );
}

function DayPicker({ block: b, ctx }: { block: Extract<PluginBlock, { type: 'day-picker' }>; ctx: BlockCtx }): React.JSX.Element | null {
  const [day, setDay] = useState(ctx.today);
  const c = ctx.collection(b.collection);
  const field = c?.fields.find(f => f.key === b.field);
  if (!c || !field) return null;
  const current = ctx.evaluator.records(c.key).find(r => r.day === day)?.data[field.key];
  const label = day === ctx.today ? 'Today' : day === addDays(ctx.today, -1) ? 'Yesterday' : ctx.stat(day, 'date');
  return (
    <View style={ui.card}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
        <Button kind="ghost" label="‹" accessibilityLabel="Previous day" onPress={() => setDay(addDays(day, -1))} />
        <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>{label}</Text>
        <Button kind="ghost" label="›" accessibilityLabel="Next day" disabled={day >= ctx.today} onPress={() => setDay(addDays(day, 1))} />
      </View>
      <View style={[s.wrapRow, { justifyContent: 'center' }]}>
        {fieldOptions(c.key, field, ctx.settings).map(o => (
          <Chip key={o.value} label={o.label} color={o.color} on={current === o.value} disabled={ctx.readOnly} onPress={() => ctx.fire.setDay(c.key, day, { [field.key]: o.value })} />
        ))}
      </View>
    </View>
  );
}

// ─── Editing ─────────────────────────────────────────────────────────────────

function EditSheet({ editing, ctx, onClose }: { editing: Editing | null; ctx: BlockCtx; onClose: () => void }): React.JSX.Element {
  const reduceMotion = useReducedMotion();
  return (
    <Modal visible={editing !== null} transparent animationType={reduceMotion ? 'fade' : 'slide'} onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <Pressable accessible={false} style={s.backdrop} onPress={onClose} />
        {editing ? <SheetBody editing={editing} ctx={ctx} onClose={onClose} /> : null}
      </KeyboardAvoidingView>
    </Modal>
  );
}

function SheetBody({ editing, ctx, onClose }: { editing: Editing; ctx: BlockCtx; onClose: () => void }): React.JSX.Element {
  const c = editing.collection;
  const title = editing.mode === 'new' ? editing.title : editing.mode === 'day' ? ctx.stat(editing.day, 'date') : 'Edit';
  const initial = editing.mode === 'edit' ? editing.record.data : editing.mode === 'day' ? initialRecordData(c, editing.record?.data) : editing.initial;
  // As stored now, not as it was when the sheet opened: the clock writes under it.
  const current = editing.mode === 'edit' ? ctx.evaluator.records(c.key).find(r => r.id === editing.record.id) ?? editing.record : editing.mode === 'day' ? editing.record : undefined;
  return (
    <View style={s.sheet}>
      <Text style={s.sheetTitle}>{title}</Text>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 24 }}>
        <RecordForm
          collection={c}
          settings={ctx.settings}
          choices={ctx.choices}
          initial={initial}
          saved={current?.data}
          clock={editing.mode === 'edit' && current ? (f, onPress) => <TimerButton onPress={onPress} collection={c} field={f} record={current} timer={ctx.timer} readOnly={ctx.readOnly} /> : undefined}
          occurredAt={editing.mode === 'edit' ? editing.record.occurred_at ?? undefined : undefined}
          submitLabel={editing.mode === 'new' ? 'Add' : 'Save'}
          disabled={ctx.readOnly}
          onCancel={onClose}
          onDelete={
            editing.mode === 'edit'
              ? () => {
                  ctx.fire.remove(editing.record);
                  onClose();
                }
              : undefined
          }
          // Closes only once the write is stored: a failed save (a value too
          // large, say) keeps the sheet open with the draft.
          onSubmit={async (data, occurredAt) => {
            const opts = occurredAt ? { occurredAt } : undefined;
            if (editing.mode === 'edit') await ctx.actions.update(editing.record, data, opts);
            else if (editing.mode === 'day') await ctx.actions.setDay(c.key, editing.day, fullDay(c, data));
            else if (c.kind === 'daily') await ctx.actions.setDay(c.key, ctx.today, fullDay(c, data));
            else await ctx.actions.add(c.key, data, opts);
            onClose();
          }}
        />
      </ScrollView>
    </View>
  );
}

function EditButton({ label, onPress }: { label: string; onPress: () => void }): React.JSX.Element {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} hitSlop={8} accessibilityLabel={label} style={{ padding: 4 }}>
      <Text style={{ fontSize: 15, color: colors.textTertiary }}>✎</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  big: { fontSize: 26, fontWeight: '700', color: colors.text, marginTop: 2 },
  medium: { fontSize: 17, fontWeight: '700', color: colors.text, marginTop: 2 },
  track: { height: 7, backgroundColor: colors.border, borderRadius: 99, marginTop: 8, overflow: 'hidden' },
  text: { fontSize: 14, lineHeight: 20, color: colors.textSecondary },
  wrapRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  list: { borderWidth: 1, borderColor: colors.border, borderRadius: 12, backgroundColor: colors.surface },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 11 },
  listDivider: { borderTopWidth: 1, borderTopColor: colors.border },
  listTitle: { fontSize: 15, fontWeight: '500', color: colors.text },
  listMeta: { fontSize: 12, color: colors.textTertiary, marginTop: 2 },
  groupHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  boardCard: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10 },
  cover: { width: 30, height: 44, borderRadius: 3 },
  move: { width: 28, height: 28, borderRadius: 6, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  picked: { backgroundColor: colors.accentSoft },
  pickedCard: { borderColor: colors.accent, borderWidth: 2 },
  movingBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  movingHint: { flex: 1, fontSize: 12, color: colors.textTertiary },
  done: {
    flexDirection: 'row', alignItems: 'center', gap: 3,
    paddingVertical: 2, paddingHorizontal: 7,
    borderWidth: 1, borderColor: colors.accent, borderRadius: 6, backgroundColor: colors.accentSoft,
  },
  doneText: { fontSize: 10, fontWeight: '600', color: colors.accent },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: { backgroundColor: colors.bg, borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 20, maxHeight: '85%' },
  sheetTitle: { fontSize: 16, fontWeight: '700', color: colors.text, marginBottom: 14 },
});
