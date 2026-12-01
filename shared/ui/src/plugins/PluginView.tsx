import { Fragment, useMemo, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';

import {
  addDays,
  fieldLabel,
  localDayOf,
  fieldOptions,
  formatStat,
  initialRecordData,
  positionChanges,
  recordTitle,
  sortByPosition,
  templateFormat,
  POSITION_KEY,
  type PluginBlock,
  type PluginCollection,
  type PluginField,
  type PluginEvaluator,
  type PluginManifest,
  type PluginRecord,
  type PluginValue,
  type PluginView as PluginViewSpec,
  type SeriesPoint,
  type Where,
} from '@pomodoso/types/plugins';

import { BreakdownBars, Legend, SeriesChart, YearGrid } from './charts.js';
import { DotGrid, DotRing, progressUnits } from './progress.js';
import { RecordForm, chipStyle, type FieldChoice } from './RecordForm.js';
import { buttonStyle, cardStyle, labelStyle } from './styles.js';

/**
 * Writes a client performs for a plugin. The client applies `rules` and
 * stamps timestamps. A returned promise settles when the write is stored.
 */
export interface PluginActions {
  /** `occurredAt` (events): when it happened, if not now. */
  add(collection: string, data: Record<string, unknown>, opts?: { occurredAt?: string | undefined }): void | Promise<unknown>;
  setDay(collection: string, day: string, data: Record<string, unknown>): void | Promise<unknown>;
  /** `occurredAt` (events): moves the record to another moment. */
  update(record: PluginRecord, data: Record<string, unknown>, opts?: { occurredAt?: string | undefined }): void | Promise<unknown>;
  remove(record: PluginRecord): void | Promise<unknown>;
  openUrl(url: string): void;
}

export interface PluginEnv {
  manifest: PluginManifest;
  settings: Record<string, unknown>;
  evaluator: PluginEvaluator;
  /** Local today, YYYY-MM-DD. */
  today: string;
  /** ISO timestamp, for "time ago". */
  now: string;
  /** IANA timezone, to put events on their local day (same as the evaluator's). */
  timeZone: string;
  weekStart: number;
  /** Signed out: everything shows, nothing writes. */
  readOnly: boolean;
  actions: PluginActions;
  /** Opens the screen of one record (a view with `of`). Without it, `opens` does nothing. */
  openRecord?: ((viewId: string, recordId: string) => void) | undefined;
  /** Full width (a `layout: wide` view in its own tab): boards show their columns side by side. */
  wide?: boolean | undefined;
  /** The user's Pomodoso tasks, for `task` fields: picked by id, shown by title. Apps see nothing else. */
  tasks?: PluginTasks | undefined;
}

export interface PluginTasks {
  list(): FieldChoice[];
  title(id: string): string | undefined;
}

type Editing =
  | { mode: 'new'; collection: PluginCollection; initial: Record<string, unknown>; title: string }
  | { mode: 'edit'; collection: PluginCollection; record: PluginRecord }
  | { mode: 'day'; collection: PluginCollection; day: string; initial: Record<string, unknown> };

/** Active tag-filter choices: collection → field → tag. Each tag-filter block owns one field. */
type TagFilters = Record<string, Record<string, string | null>>;

interface BlockCtx extends PluginEnv {
  collection(key: string): PluginCollection | undefined;
  /** `$ref` strings resolve; anything else is a literal. */
  resolve(v: unknown): unknown;
  stat(v: PluginValue, format?: Parameters<typeof formatStat>[1]): string;
  /** A label with its `{$ref}` templates filled in. */
  text(label: string): string;
  tagFilters: TagFilters;
  setTagFilter(collection: string, field: string, tag: string | null): void;
  /** Live records of a collection after the view's tag filter. */
  filtered(collection: string, where?: Parameters<PluginEvaluator['records']>[1]): PluginRecord[];
  edit(e: Editing): void;
  /** What a `ref` or `task` field can be set to; undefined when this client can't list them (tasks on the web). */
  choices(field: PluginField): FieldChoice[] | undefined;
}

/**
 * Renders one view of a plugin: its blocks, top to bottom. A view with `of`
 * is the screen of `record` (its id), which its blocks read as `$record`.
 */
export function PluginView({ env: outer, view, record }: { env: PluginEnv; view: PluginViewSpec; record?: string | undefined }) {
  const [tagFilters, setTagFilters] = useState<TagFilters>({});
  const [editing, setEditing] = useState<Editing | null>(null);
  const collections = useMemo(() => new Map(outer.manifest.collections.map((c) => [c.key, c])), [outer.manifest]);
  const evaluator = useMemo(() => (record ? outer.evaluator.forRecord(record) : outer.evaluator), [outer.evaluator, record]);
  const env: PluginEnv = { ...outer, evaluator };

  const ctx: BlockCtx = {
    ...env,
    collection: (key) => collections.get(key),
    resolve: (v) => (typeof v === 'string' && v.startsWith('$') ? env.evaluator.value(v) : v),
    stat: (v, format) => formatStat(v, format, env.now),
    text: (label) => env.evaluator.template(label, templateFormat(env.manifest, env.now)),
    tagFilters,
    setTagFilter: (c, field, tag) => setTagFilters((s) => ({ ...s, [c]: { ...s[c], [field]: tag } })),
    filtered: (c, where) => {
      const rows = env.evaluator.records(c, where);
      const spec = collections.get(c);
      const active = Object.entries(tagFilters[c] ?? {}).filter((e): e is [string, string] => e[1] !== null);
      if (!spec || active.length === 0) return rows;
      // Every active choice applies: two filters on different fields combine.
      return rows.filter((r) => active.every(([field, tag]) => valuesOf(recordValue(spec, r, field)).includes(tag)));
    },
    edit: (e) => {
      if (!env.readOnly) setEditing(e);
    },
    choices: (f) => {
      if (f.type === 'task') return env.tasks?.list();
      if (f.type !== 'ref' || !f.collection) return [];
      return env.evaluator.records(f.collection).map((r) => ({ value: r.id, label: recordTitle(env.manifest, r) }));
    },
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {view.blocks.map((b, i) => (
        <Block key={i} block={b} ctx={ctx} />
      ))}
      {editing ? <EditSheet editing={editing} ctx={ctx} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

/** A record's field, or the field's default when the record predates it (as the evaluator reads it). */
function recordValue(c: PluginCollection, r: PluginRecord, key: string): unknown {
  if (key === 'created_at') return r.created_at;
  if (key === 'updated_at') return r.updated_at;
  // Built in only for the kind that owns them: an item may declare its own `day`.
  if (key === 'occurred_at' && c.kind === 'event') return r.occurred_at ?? undefined;
  if (key === 'day' && c.kind === 'daily') return r.day ?? undefined;
  const v = r.data[key];
  return v !== undefined ? v : c.fields.find((f) => f.key === key)?.default;
}

/** A tag-like value as a list: tags and multiselects are lists, a select is one string. */
function valuesOf(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  return typeof v === 'string' && v !== '' ? [v] : [];
}

/**
 * A full-form save of a daily record: fields left empty go as null, so the
 * merge in setDay clears them instead of keeping the old value.
 */
function fullDay(c: PluginCollection, data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(c.fields.map((f) => [f.key, data[f.key] ?? null]));
}

function resolveMap(ctx: BlockCtx, map: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(map ?? {})) {
    const r = ctx.resolve(v);
    if (r !== null && r !== undefined) out[k] = r;
  }
  return out;
}

function Block({ block: b, ctx }: { block: PluginBlock; ctx: BlockCtx }): ReactNode {
  switch (b.type) {
    case 'counter-button': {
      const c = ctx.collection(b.adds);
      if (!c) return null;
      const initial = initialRecordData(c, resolveMap(ctx, b.set));
      const add = (
        <button
          type="button"
          disabled={ctx.readOnly}
          onClick={() => (b.details === 'form' ? ctx.edit({ mode: 'new', collection: c, initial, title: ctx.text(b.label) }) : ctx.actions.add(c.key, initial))}
          style={{ ...buttonStyle('primary'), padding: '12px', fontSize: 14, opacity: ctx.readOnly ? 0.5 : 1, flex: 1 }}
        >
          + {ctx.text(b.label)}
        </button>
      );
      if (!b.subtract) return add;
      const last = latestToday(ctx.evaluator.records(c.key), ctx.today, ctx.timeZone);
      return (
        <div style={{ display: 'flex', gap: 6 }}>
          {add}
          <button
            type="button"
            aria-label={`Remove the last one from today`}
            title="Remove the last one from today"
            disabled={ctx.readOnly || !last}
            onClick={() => last && ctx.actions.remove(last)}
            style={{ ...buttonStyle('secondary'), padding: '12px 16px', fontSize: 14, opacity: ctx.readOnly || !last ? 0.5 : 1 }}
          >
            −
          </button>
        </div>
      );
    }

    case 'add-button': {
      const c = ctx.collection(b.adds);
      if (!c) return null;
      return (
        <button
          type="button"
          disabled={ctx.readOnly}
          onClick={() => ctx.edit({ mode: 'new', collection: c, initial: initialRecordData(c, resolveMap(ctx, b.prefill)), title: ctx.text(b.label) })}
          style={{ ...buttonStyle('secondary'), opacity: ctx.readOnly ? 0.5 : 1 }}
        >
          + {ctx.text(b.label)}
        </button>
      );
    }

    case 'form':
      return <InlineForm collectionKey={b.collection} ctx={ctx} />;

    case 'stat':
      return (
        <div style={cardStyle}>
          <div style={labelStyle}>{ctx.text(b.label)}</div>
          <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--color-text)', marginTop: 2 }}>{ctx.stat(ctx.evaluator.value(b.value), b.format)}</div>
        </div>
      );

    case 'stat-row':
      return (
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${b.items.length}, 1fr)`, gap: 6 }}>
          {b.items.map((it, i) => (
            <div key={i} style={{ ...cardStyle, padding: '8px 10px' }}>
              <div style={{ ...labelStyle, fontSize: 10 }}>{ctx.text(it.label)}</div>
              <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-text)', marginTop: 2 }}>{ctx.stat(ctx.evaluator.value(it.value), it.format)}</div>
            </div>
          ))}
        </div>
      );

    case 'progress': {
      const v = num(ctx.evaluator.value(b.value)) ?? 0;
      const max = num(ctx.evaluator.value(b.max));
      const pct = max && max > 0 ? Math.max(0, Math.min(100, (v / max) * 100)) : v > 0 ? 100 : 0;
      const over = max !== undefined && v > max;
      const reached = max !== undefined && v >= max;
      const color = b.invert ? (over ? 'var(--color-accent)' : 'var(--color-success)') : reached ? 'var(--color-success)' : 'var(--color-accent)';
      const style = progressStyleOf(ctx.resolve(b.style));
      // A percent reads alone ("43.3%"); a count reads against its max ("158 / 365").
      const alone = b.format === 'share' || b.format === 'percent';
      const label = b.label !== undefined ? ctx.text(b.label) : b.invert ? 'Today' : 'Progress';
      // `share` is the value as a share of max: 158 of 365 reads 43.3%.
      const headline = b.format === 'share' && max ? ctx.stat(v / max, 'share') : ctx.stat(v, b.format);
      const numbers = (
        <span style={{ fontSize: 13, fontWeight: 700, color: over && b.invert ? 'var(--color-accent)' : 'var(--color-text)' }}>
          {headline}
          {alone ? null : <span style={{ fontWeight: 400, color: 'var(--color-text-muted)' }}> / {max === undefined ? '—' : ctx.stat(max, b.format)}</span>}
        </span>
      );
      if (style === 'ring') {
        return (
          <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
            <DotRing fraction={pct / 100} units={progressUnits(max, 120, 60)} size={150}>
              <span style={{ fontSize: 20, fontWeight: 700, color: 'var(--color-text)' }}>{alone ? headline : `${Math.round(pct)}%`}</span>
              <span style={{ ...labelStyle, fontSize: 10 }}>{label}</span>
            </DotRing>
            {alone ? null : numbers}
          </div>
        );
      }
      return (
        <div style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <span style={labelStyle}>{label}</span>
            {numbers}
          </div>
          {style === 'dots' ? (
            <div style={{ marginTop: 8 }}>
              <DotGrid fraction={pct / 100} units={progressUnits(max, 400, 100)} />
            </div>
          ) : (
            <div style={{ height: 6, background: 'var(--color-border)', borderRadius: 99, marginTop: 6, overflow: 'hidden' }}>
              <div style={{ height: '100%', width: `${pct}%`, background: color, transition: 'width 0.2s' }} />
            </div>
          )}
        </div>
      );
    }

    case 'chart': {
      const series = ctx.evaluator.value(b.series);
      const reference = b.reference === undefined ? undefined : num(ctx.evaluator.value(b.reference));
      return (
        <div style={cardStyle}>
          {b.label ? <div style={{ ...labelStyle, marginBottom: 6 }}>{ctx.text(b.label)}</div> : null}
          <SeriesChart
            kind={b.kind}
            group={'group' in b.series && b.series.group ? b.series.group : 'day'}
            series={Array.isArray(series) ? (series as SeriesPoint[]) : []}
            reference={reference}
          />
        </div>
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
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          <button type="button" onClick={() => pick(null)} style={chipStyle(current === null)}>All</button>
          {[...all].sort().map((t) => (
            <button key={t} type="button" onClick={() => pick(current === t ? null : t)} style={chipStyle(current === t)}>
              {t}
            </button>
          ))}
        </div>
      );
    }

    case 'board':
      return <BoardBlock block={b} ctx={ctx} />;

    case 'year-grid': {
      const c = ctx.collection(b.collection);
      if (!c) return null;
      const field = b.color_by ? c.fields.find((f) => f.key === b.color_by) : undefined;
      const options = field ? fieldOptions(c.key, field, ctx.settings) : [];
      const colors = new Map(options.map((o) => [o.value, o.color]));
      // Daily records carry their day; events land on the local day they happened.
      const dayOfRecord = (r: PluginRecord) => (c.kind === 'daily' ? r.day : r.occurred_at ? localDayOf(r.occurred_at, ctx.timeZone) : undefined);
      const byDay = new Map<string, PluginRecord>();
      for (const r of ctx.evaluator.records(c.key)) {
        const d = dayOfRecord(r);
        if (d) byDay.set(d, r);
      }
      const year = Number(ctx.today.slice(0, 4));
      return (
        <div style={cardStyle}>
          <div style={{ ...labelStyle, marginBottom: 6 }}>{year}</div>
          <YearGrid
            year={year}
            weekStart={ctx.weekStart}
            today={ctx.today}
            colorOf={(day) => {
              const r = byDay.get(day);
              if (!r) return undefined;
              if (!b.color_by) return 'var(--color-accent)';
              return colors.get(String(recordValue(c, r, b.color_by))) ?? 'var(--color-accent)';
            }}
            onPick={
              c.kind === 'daily' && !ctx.readOnly
                ? (day) => ctx.edit({ mode: 'day', collection: c, day, initial: initialRecordData(c, byDay.get(day)?.data) })
                : undefined
            }
          />
          {b.legend && options.length > 0 ? (
            <div style={{ marginTop: 8 }}>
              <Legend options={options} />
            </div>
          ) : null}
        </div>
      );
    }

    case 'day-picker':
      return <DayPicker block={b} ctx={ctx} />;

    case 'breakdown': {
      const c = ctx.collection(b.collection);
      const field = c?.fields.find((f) => f.key === b.field);
      if (!c || !field) return null;
      // Tags declare no options: the bars are the tags the records use.
      const options =
        field.type === 'tags'
          ? [...new Set(ctx.evaluator.records(c.key).flatMap((r) => valuesOf(recordValue(c, r, field.key))))].sort().map((t) => ({ value: t, label: t }))
          : fieldOptions(c.key, field, ctx.settings);
      const rows = options.map((option) => ({
        option,
        count: num(ctx.evaluator.value({ count: c.key, where: { [field.key]: option.value }, ...(b.range ? { range: b.range } : {}) })) ?? 0,
      }));
      return (
        <div style={cardStyle}>
          <div style={{ ...labelStyle, marginBottom: 8 }}>{fieldLabel(field)}</div>
          <BreakdownBars rows={rows} />
        </div>
      );
    }

    case 'text':
      return (
        <p style={{ margin: 0, fontSize: 12, lineHeight: 1.5, color: 'var(--color-text-muted)', whiteSpace: 'pre-wrap' }}>
          {ctx.text(b.text)}
        </p>
      );
  }
}

function num(v: PluginValue): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** A progress style from the file or a setting; anything else draws a bar. */
export function progressStyleOf(v: unknown): 'bar' | 'ring' | 'dots' {
  return v === 'ring' || v === 'dots' ? v : 'bar';
}

/** The most recent event of `today` (local), for a − button. */
export function latestToday(records: readonly PluginRecord[], today: string, timeZone: string): PluginRecord | undefined {
  let best: PluginRecord | undefined;
  for (const r of records) {
    if (!r.occurred_at || localDayOf(r.occurred_at, timeZone) !== today) continue;
    if (!best || r.occurred_at > best.occurred_at!) best = r;
  }
  return best;
}

// ─── Blocks with state ───────────────────────────────────────────────────────

function InlineForm({ collectionKey, ctx }: { collectionKey: string; ctx: BlockCtx }) {
  const [round, setRound] = useState(0);
  const [saved, setSaved] = useState(false);
  const c = ctx.collection(collectionKey);
  if (!c) return null;
  // A daily form edits today's record, so it starts from what's saved.
  const todays = c.kind === 'daily' ? ctx.evaluator.records(c.key).find((r) => r.day === ctx.today) : undefined;
  return (
    <div style={cardStyle}>
      <RecordForm
        choices={ctx.choices}
        // Remounts from the saved record once the write lands (its updated_at changes).
        key={`${round}:${todays?.id ?? ''}:${todays?.updated_at ?? ''}`}
        collection={c}
        settings={ctx.settings}
        initial={initialRecordData(c, todays?.data)}
        submitLabel={saved ? 'Saved ✓' : 'Save'}
        disabled={ctx.readOnly}
        onSubmit={async (data, occurredAt) => {
          // Reset only after the write is stored, so the form never restarts from the old values.
          if (c.kind === 'daily') await ctx.actions.setDay(c.key, ctx.today, fullDay(c, data));
          else await ctx.actions.add(c.key, data, occurredAt ? { occurredAt } : undefined);
          setRound((n) => n + 1);
          setSaved(true);
          setTimeout(() => setSaved(false), 1500);
        }}
      />
    </div>
  );
}

/** A record's field as short text: option labels for selects, joined tags, formatted numbers. */
function displayValue(ctx: BlockCtx, c: PluginCollection, key: string, r: PluginRecord): string {
  const f = c.fields.find((x) => x.key === key);
  const v = recordValue(c, r, key);
  if (v === undefined || v === null || v === '') return '';
  if (f && (f.type === 'select' || f.type === 'multiselect')) {
    const labels = new Map(fieldOptions(c.key, f, ctx.settings).map((o) => [o.value, o.label]));
    return (Array.isArray(v) ? v : [v]).map((x) => labels.get(String(x)) ?? String(x)).join(', ');
  }
  if (f?.type === 'rating' && typeof v === 'number') return '★'.repeat(Math.max(0, Math.min(10, Math.round(v))));
  if (f?.type === 'duration') return ctx.stat(v as PluginValue, 'duration');
  if (f?.type === 'date') return ctx.stat(v as PluginValue, 'date');
  if (f?.type === 'boolean') return v ? fieldLabel(f) : '';
  if (f?.type === 'task') return ctx.tasks ? ctx.tasks.title(String(v)) ?? 'Task deleted' : 'Linked task';
  if (f?.type === 'ref') {
    const target = f.collection ? ctx.evaluator.records(f.collection).find((x) => x.id === v) : undefined;
    return target ? recordTitle(ctx.manifest, target) : 'Deleted';
  }
  return ctx.stat(v as PluginValue);
}

type SortSpec = 'manual' | { field: string; order?: 'asc' | 'desc' | undefined } | undefined;

function sortRecords(c: PluginCollection, rows: PluginRecord[], sort: SortSpec): PluginRecord[] {
  if (sort === 'manual') return sortByPosition(rows);
  const field = sort?.field ?? 'created_at';
  const dir = (sort?.order ?? (sort ? 'asc' : 'desc')) === 'asc' ? 1 : -1;
  const key = (r: PluginRecord): string | number => {
    const v = recordValue(c, r, field);
    return typeof v === 'number' ? v : typeof v === 'string' ? v.toLowerCase() : '';
  };
  return [...rows].sort((a, b) => {
    const x = key(a);
    const y = key(b);
    return x < y ? -dir : x > y ? dir : 0;
  });
}

/**
 * Puts `r` at `index` of `list` (shown order, `r` left out) in a manual
 * order, writing the positions that change; `set` goes on `r` too (a board
 * card's new column).
 */
function reorder(ctx: BlockCtx, list: PluginRecord[], r: PluginRecord, index: number, set: Record<string, unknown> = {}) {
  const byId = new Map(list.map((x) => [x.id, x]));
  byId.set(r.id, r);
  for (const ch of positionChanges(list, r.id, index)) {
    const x = byId.get(ch.id);
    if (x) void ctx.actions.update(x, { ...x.data, ...(x.id === r.id ? set : {}), [POSITION_KEY]: ch.position });
  }
}

/** Dragging over row `i`: the slot above it or below it, by which half the pointer is in. */
function slotAt(e: DragEvent<HTMLElement>, i: number): number {
  const box = e.currentTarget.getBoundingClientRect();
  return e.clientY < box.top + box.height / 2 ? i : i + 1;
}

/** A slot among all the rows shown, as an index among the rows without the dragged one. */
function indexWithout(list: PluginRecord[], id: string, slot: number): number {
  const from = list.findIndex((x) => x.id === id);
  return from >= 0 && from < slot ? slot - 1 : slot;
}

/** Where a dragged row would land. */
function DropLine() {
  return <div aria-hidden style={{ height: 2, margin: '-1px 0', borderRadius: 1, background: 'var(--color-accent)' }} />;
}

/** Alt+↑ / Alt+↓ on a row of a manual order: the keyboard's drag. */
function arrowMove(e: KeyboardEvent, at: number, count: number, move: (index: number) => void) {
  if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
  const to = at + (e.key === 'ArrowUp' ? -1 : 1);
  e.preventDefault();
  e.stopPropagation();
  if (to >= 0 && to < count) move(to);
}

function ListBlock({ block: b, ctx }: { block: Extract<PluginBlock, { type: 'list' }>; ctx: BlockCtx }) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [slot, setSlot] = useState<number | null>(null);
  const c = ctx.collection(b.collection);
  if (!c) return null;
  const rows = sortRecords(c, ctx.filtered(c.key, b.filter), b.sort);
  if (rows.length === 0) return <Empty>Nothing here yet.</Empty>;
  // `sort: manual`: rows drag into place (or Alt+↑/↓), and the order is stored on them.
  const canDrag = b.sort === 'manual' && !ctx.readOnly && rows.length > 1;
  const moveTo = (r: PluginRecord, index: number) => reorder(ctx, rows.filter((x) => x.id !== r.id), r, index);
  const endDrag = () => {
    setDragging(null);
    setSlot(null);
  };
  return (
    <div
      onDragOver={(e) => {
        if (dragging) e.preventDefault();
      }}
      onDrop={(e) => {
        e.preventDefault();
        const r = rows.find((x) => x.id === dragging);
        if (r && slot !== null) moveTo(r, indexWithout(rows, r.id, slot));
        endDrag();
      }}
      style={{ display: 'flex', flexDirection: 'column', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)' }}
    >
      {rows.map((r, i) => {
        const url = b.open ? recordValue(c, r, b.open) : undefined;
        const primary = displayValue(ctx, c, b.primary, r) || 'Untitled';
        const secondary = (b.secondary ?? []).map((k) => displayValue(ctx, c, k, r)).filter(Boolean).join(' · ');
        return (
          <Fragment key={r.id}>
          {dragging && slot === i && dragging !== r.id && rows[i - 1]?.id !== dragging ? <DropLine /> : null}
          <div
            draggable={canDrag}
            onDragStart={(e) => {
              e.dataTransfer.setData('text/plain', r.id);
              e.dataTransfer.effectAllowed = 'move';
              setDragging(r.id);
            }}
            onDragEnd={endDrag}
            onDragOver={(e) => {
              if (!dragging) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              setSlot(slotAt(e, i));
            }}
            onKeyDown={canDrag ? (e) => arrowMove(e, i, rows.length, (to) => moveTo(r, to)) : undefined}
            title={canDrag ? 'Drag to reorder (or Alt+↑ / Alt+↓)' : undefined}
            style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderTop: i === 0 ? 'none' : '1px solid var(--color-border)', cursor: canDrag ? 'grab' : undefined, opacity: dragging === r.id ? 0.4 : 1 }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              {typeof url === 'string' && url ? (
                <a
                  href={url}
                  onClick={(e) => {
                    e.preventDefault();
                    ctx.actions.openUrl(url);
                  }}
                  style={{ fontSize: 12, fontWeight: 500, color: 'var(--color-text)', textDecoration: 'none', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  title={url}
                >
                  {primary}
                </a>
              ) : b.opens && ctx.openRecord ? (
                <button
                  type="button"
                  onClick={() => ctx.openRecord!(b.opens!, r.id)}
                  style={{ display: 'block', width: '100%', padding: 0, border: 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left', fontSize: 12, fontWeight: 500, color: 'var(--color-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                >
                  {primary} <span style={{ color: 'var(--color-text-faint)' }}>›</span>
                </button>
              ) : (
                <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--color-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{primary}</div>
              )}
              {secondary ? <div style={{ fontSize: 10, color: 'var(--color-text-faint)', marginTop: 1 }}>{secondary}</div> : null}
            </div>
            {b.swipe && !ctx.readOnly ? (
              <button type="button" onClick={() => ctx.actions.update(r, { ...r.data, ...resolveMap(ctx, b.swipe!.set) })} style={{ ...chipStyle(false), flexShrink: 0 }}>
                {b.swipe.label !== undefined ? ctx.text(b.swipe.label) : 'Done'}
              </button>
            ) : null}
            {!ctx.readOnly ? <EditButton onClick={() => ctx.edit({ mode: 'edit', collection: c, record: r })} /> : null}
          </div>
          {dragging && slot === rows.length && i === rows.length - 1 && dragging !== r.id ? <DropLine /> : null}
          </Fragment>
        );
      })}
    </div>
  );
}

/**
 * Literal `field: value` pairs of a filter, resolved: what a record added
 * from a filtered board must carry to show up in it (`{ issue: $record }`).
 */
function filterFills(ctx: BlockCtx, filter: Where | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(filter ?? {})) {
    if (v === null || typeof v === 'object') continue;
    const r = ctx.resolve(v);
    if (r !== null && r !== undefined) out[k] = r;
  }
  return out;
}

function BoardBlock({ block: b, ctx }: { block: Extract<PluginBlock, { type: 'board' }>; ctx: BlockCtx }) {
  const [dragging, setDragging] = useState<string | null>(null);
  // The column a card is dragged over, and in a manual order the slot in it.
  const [over, setOver] = useState<{ group: string; slot: number | null } | null>(null);
  const c = ctx.collection(b.collection);
  const groupField = c?.fields.find((f) => f.key === b.group_by);
  if (!c || !groupField) return null;
  const rows = sortRecords(c, ctx.filtered(c.key, b.filter), b.sort);
  const groups = fieldOptions(c.key, groupField, ctx.settings);
  const wide = ctx.wide === true;
  const manual = b.sort === 'manual';
  // Cards drag between the side-by-side columns; in a manual order, also up
  // and down a column, stacked or not.
  const canDrag = (wide || manual) && !ctx.readOnly;
  const columnOf = (value: string) => rows.filter((r) => recordValue(c, r, groupField.key) === value);

  const tap = (r: PluginRecord) => (b.opens && ctx.openRecord ? ctx.openRecord(b.opens, r.id) : ctx.edit({ mode: 'edit', collection: c, record: r }));
  /** To column `to`; in a manual order at `index` of it (the top by default). */
  const move = (id: string, to: string, index = 0) => {
    const r = rows.find((x) => x.id === id);
    if (!r) return;
    const set = recordValue(c, r, groupField.key) !== to ? { [groupField.key]: to } : {};
    if (manual) reorder(ctx, columnOf(to).filter((x) => x.id !== id), r, index, set);
    else if (Object.keys(set).length > 0) void ctx.actions.update(r, { ...r.data, ...set });
  };
  const addTo = (group: string) =>
    ctx.edit({ mode: 'new', collection: c, title: `Add to ${groups.find((g) => g.value === group)?.label ?? group}`, initial: initialRecordData(c, { ...filterFills(ctx, b.filter), [groupField.key]: group }) });
  const endDrag = () => {
    setDragging(null);
    setOver(null);
  };

  /** What makes a column take a dropped card. */
  const dropTarget = (value: string, cards: PluginRecord[]) => ({
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (!canDrag || !dragging) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setOver((o) => (o?.group === value ? o : { group: value, slot: null }));
    },
    onDragLeave: (e: DragEvent<HTMLElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o?.group === value ? null : o));
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      e.preventDefault();
      const id = e.dataTransfer.getData('text/plain') || dragging;
      const slot = over?.group === value ? over.slot : null;
      endDrag();
      if (!id) return;
      if (!manual) move(id, value);
      else move(id, value, slot === null ? cards.filter((x) => x.id !== id).length : indexWithout(cards, id, slot));
    },
  });

  const cardOf = (r: PluginRecord, i: number, cards: PluginRecord[], value: string) => {
    const image = b.card.image ? recordValue(c, r, b.card.image) : undefined;
    const subtitle = b.card.subtitle ? displayValue(ctx, c, b.card.subtitle, r) : '';
    const badge = b.card.badge ? displayValue(ctx, c, b.card.badge, r) : '';
    return (
      <button
        key={r.id}
        type="button"
        draggable={canDrag}
        onDragStart={(e) => {
          e.dataTransfer.setData('text/plain', r.id);
          e.dataTransfer.effectAllowed = 'move';
          setDragging(r.id);
        }}
        onDragEnd={endDrag}
        onDragOver={
          manual
            ? (e) => {
                if (!canDrag || !dragging) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'move';
                setOver({ group: value, slot: slotAt(e, i) });
              }
            : undefined
        }
        onKeyDown={manual && !ctx.readOnly ? (e) => arrowMove(e, i, cards.length, (to) => move(r.id, value, to)) : undefined}
        onClick={() => tap(r)}
        title={manual && canDrag ? 'Drag to reorder (or Alt+↑ / Alt+↓)' : undefined}
        style={{ ...cardStyle, padding: wide ? '8px 10px' : '6px 8px', display: 'flex', gap: 8, alignItems: 'center', textAlign: 'left', cursor: canDrag ? 'grab' : ctx.readOnly ? 'default' : 'pointer', fontFamily: 'inherit', opacity: dragging === r.id ? 0.4 : 1, width: '100%' }}
      >
        {typeof image === 'string' && /^https:\/\//.test(image) ? (
          <img src={image} alt="" referrerPolicy="no-referrer" style={{ width: 26, height: 38, objectFit: 'cover', borderRadius: 3, flexShrink: 0 }} />
        ) : null}
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: 'block', fontSize: wide ? 13 : 12, fontWeight: 500, color: 'var(--color-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: wide ? 'normal' : 'nowrap' }}>
            {displayValue(ctx, c, b.card.title, r) || 'Untitled'}
          </span>
          {subtitle ? <span style={{ display: 'block', fontSize: 10, color: 'var(--color-text-faint)' }}>{subtitle}</span> : null}
        </span>
        {badge ? <span style={{ fontSize: 10, color: 'var(--color-warning)', flexShrink: 0 }}>{badge}</span> : null}
        {!ctx.readOnly ? <MoveButtons at={groups.findIndex((g) => g.value === recordValue(c, r, groupField.key))} count={groups.length} labels={groups.map((g) => g.label)} onMove={(gi) => move(r.id, groups[gi]!.value)} /> : null}
      </button>
    );
  };

  /** A column's cards, with a line where a dragged card would land. */
  const cardsOf = (value: string, cards: PluginRecord[]) => {
    const slot = manual && dragging && over?.group === value ? over.slot : null;
    // No line where the card already is.
    const noop = (at: number) => cards[at]?.id === dragging || cards[at - 1]?.id === dragging;
    const line = (at: number) => (slot === at && !noop(at) ? <DropLine key={`line-${at}`} /> : null);
    return [...cards.flatMap((r, i) => [line(i), cardOf(r, i, cards, value)]), line(cards.length)];
  };

  const header = (g: (typeof groups)[number], count: number) => (
    <div style={{ ...labelStyle, display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}>
      {g.color ? <span style={{ width: 8, height: 8, borderRadius: 2, background: g.color }} /> : null}
      {g.label}
      <span style={{ color: 'var(--color-text-faint)', fontWeight: 400 }}>{count}</span>
    </div>
  );

  if (wide) {
    // Columns side by side; a card drags to another column to move it there.
    return (
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${groups.length}, minmax(200px, 1fr))`, gap: 12, overflowX: 'auto', alignItems: 'start' }}>
        {groups.map((g) => {
          const cards = columnOf(g.value);
          const hot = over?.group === g.value;
          return (
            <section
              key={g.value}
              {...dropTarget(g.value, cards)}
              style={{ background: hot ? 'var(--color-accent-soft)' : 'var(--color-surface-2, rgba(0,0,0,0.03))', border: `1px ${hot ? 'dashed var(--color-accent)' : 'solid var(--color-border)'}`, borderRadius: 'var(--radius-md)', padding: 8, display: 'flex', flexDirection: 'column', gap: 6, minHeight: 120 }}
            >
              {header(g, cards.length)}
              {cardsOf(g.value, cards)}
              {!ctx.readOnly ? (
                <button type="button" onClick={() => addTo(g.value)} style={{ ...buttonStyle('ghost'), justifyContent: 'flex-start', fontSize: 12 }}>
                  + Add
                </button>
              ) : null}
            </section>
          );
        })}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {groups.map((g) => {
        const cards = columnOf(g.value);
        return (
          <section key={g.value} {...(canDrag ? dropTarget(g.value, cards) : {})}>
            {header(g, cards.length)}
            {cards.length === 0 ? null : <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>{cardsOf(g.value, cards)}</div>}
          </section>
        );
      })}
      {rows.length === 0 ? <Empty>Nothing here yet.</Empty> : null}
    </div>
  );
}

/**
 * ‹ › on a board card: to the previous or next column, without dragging.
 * Spans, not buttons, since the card itself is a button.
 */
function MoveButtons({ at, count, labels, onMove }: { at: number; count: number; labels: string[]; onMove: (i: number) => void }) {
  const arrow = (to: number, glyph: string) => {
    const ok = to >= 0 && to < count && at >= 0;
    return (
      <span
        role="button"
        tabIndex={ok ? 0 : -1}
        aria-label={ok ? `Move to ${labels[to]}` : undefined}
        title={ok ? `Move to ${labels[to]}` : undefined}
        aria-disabled={!ok}
        onClick={(e) => {
          e.stopPropagation();
          if (ok) onMove(to);
        }}
        onKeyDown={(e) => {
          if (ok && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            e.stopPropagation();
            onMove(to);
          }
        }}
        style={{ width: 20, height: 20, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-border)', fontSize: 12, lineHeight: 1, color: 'var(--color-text-muted)', cursor: ok ? 'pointer' : 'default', opacity: ok ? 1 : 0.25 }}
      >
        {glyph}
      </span>
    );
  };
  return (
    <span style={{ display: 'inline-flex', gap: 3, flexShrink: 0 }}>
      {arrow(at - 1, '‹')}
      {arrow(at + 1, '›')}
    </span>
  );
}

function DayPicker({ block: b, ctx }: { block: Extract<PluginBlock, { type: 'day-picker' }>; ctx: BlockCtx }) {
  const [day, setDay] = useState(ctx.today);
  const c = ctx.collection(b.collection);
  const field = c?.fields.find((f) => f.key === b.field);
  if (!c || !field) return null;
  const current = ctx.evaluator.records(c.key).find((r) => r.day === day)?.data[field.key];
  const label = day === ctx.today ? 'Today' : day === addDays(ctx.today, -1) ? 'Yesterday' : ctx.stat(day, 'date');
  return (
    <div style={cardStyle}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
        <button type="button" aria-label="Previous day" onClick={() => setDay(addDays(day, -1))} style={buttonStyle('ghost')}>‹</button>
        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-text)' }}>{label}</span>
        <button type="button" aria-label="Next day" disabled={day >= ctx.today} onClick={() => setDay(addDays(day, 1))} style={{ ...buttonStyle('ghost'), opacity: day >= ctx.today ? 0.3 : 1 }}>›</button>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, justifyContent: 'center' }}>
        {fieldOptions(c.key, field, ctx.settings).map((o) => (
          <button
            key={o.value}
            type="button"
            disabled={ctx.readOnly}
            onClick={() => ctx.actions.setDay(c.key, day, { [field.key]: o.value })}
            style={{ ...chipStyle(current === o.value, o.color), opacity: ctx.readOnly ? 0.6 : 1 }}
          >
            {o.color ? <span style={{ width: 8, height: 8, borderRadius: 2, background: o.color, marginRight: 5 }} /> : null}
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

// ─── Editing ─────────────────────────────────────────────────────────────────

function EditSheet({ editing, ctx, onClose }: { editing: Editing; ctx: BlockCtx; onClose: () => void }) {
  const c = editing.collection;
  const title = editing.mode === 'new' ? editing.title : editing.mode === 'day' ? ctx.stat(editing.day, 'date') : 'Edit';
  const initial = editing.mode === 'edit' ? editing.record.data : editing.initial;
  return (
    <div
      role="dialog"
      aria-label={title}
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'rgba(0,0,0,0.35)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ background: 'var(--color-bg)', borderTop: '1px solid var(--color-border)', borderRadius: 'var(--radius-lg) var(--radius-lg) 0 0', padding: '14px', width: '100%', maxHeight: '85%', overflowY: 'auto', boxSizing: 'border-box' }}
      >
        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text)', marginBottom: 12 }}>{title}</div>
        <RecordForm
          collection={c}
          settings={ctx.settings}
          choices={ctx.choices}
          initial={initial}
          occurredAt={editing.mode === 'edit' ? editing.record.occurred_at ?? undefined : undefined}
          submitLabel={editing.mode === 'new' ? 'Add' : 'Save'}
          disabled={ctx.readOnly}
          onCancel={onClose}
          onDelete={
            editing.mode === 'edit'
              ? () => {
                  ctx.actions.remove(editing.record);
                  onClose();
                }
              : undefined
          }
          onSubmit={(data, occurredAt) => {
            const opts = occurredAt ? { occurredAt } : undefined;
            if (editing.mode === 'edit') ctx.actions.update(editing.record, data, opts);
            else if (editing.mode === 'day') ctx.actions.setDay(c.key, editing.day, fullDay(c, data));
            else if (c.kind === 'daily') ctx.actions.setDay(c.key, ctx.today, fullDay(c, data));
            else ctx.actions.add(c.key, data, opts);
            onClose();
          }}
        />
      </div>
    </div>
  );
}

function EditButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" aria-label="Edit" onClick={onClick} style={{ border: 'none', background: 'none', cursor: 'pointer', color: 'var(--color-text-faint)', padding: 2, flexShrink: 0 }}>
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M11 2.5l2.5 2.5L6 12.5H3.5V10z" />
      </svg>
    </button>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <div style={{ fontSize: 11, color: 'var(--color-text-faint)', textAlign: 'center', padding: '12px 0' }}>{children}</div>;
}
