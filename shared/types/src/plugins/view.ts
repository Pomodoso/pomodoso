// What every client needs to show and edit a plugin, beyond computing values:
// a field's effective options, a record's starting data, what a write still
// lacks, the `rules` applied on a write, and how a stat reads on screen.
//
// Kept here, not in a client, so the extension, web and mobile agree on
// labels, defaults and rule behavior.

import type { StatFormat } from './catalog.ts';
import { createEvaluator, type EvalContext, type PluginEvaluator, type PluginRecord, type PluginValue } from './compute.ts';
import type { PluginCollection, PluginField, PluginManifest, SelectOption, Where } from './manifest.ts';

export interface FieldChoice {
  value: string;
  label: string;
  displayOnly?: boolean;
}

export type FieldChoices = (field: PluginField, linked?: unknown) => FieldChoice[] | undefined;

/** A saved link can still supply its title without becoming a new destination. */
export function refChoices(manifest: PluginManifest, evaluator: PluginEvaluator, field: PluginField, linked?: unknown): FieldChoice[] {
  if (field.type !== 'ref' || !field.collection) return [];
  const options: FieldChoice[] = evaluator.records(field.collection, field.where).map((r) => ({ value: r.id, label: recordTitle(manifest, r) }));
  if (field.where && linked && !options.some((o) => o.value === linked)) {
    const current = evaluator.records(field.collection).find((r) => r.id === linked);
    if (current) options.push({ value: current.id, label: recordTitle(manifest, current), displayOnly: true });
  }
  return options;
}

export function matchingChoices(choices: FieldChoice[], search: string): FieldChoice[] {
  const needle = search.trim().toLowerCase();
  return choices.filter((c) => !c.displayOnly && (!needle || c.label.toLowerCase().includes(needle))).slice(0, 8);
}

/** Validate prefills and drafts against the same choices the picker shows, before checking required fields. */
export function recordFormState(collection: PluginCollection, draft: Record<string, unknown>, saved?: Record<string, unknown>, choices?: FieldChoices) {
  const data = { ...draft };
  const options = collection.fields.map((f) => {
    const linked = saved?.[f.key];
    const items = choices?.(f, linked);
    if (f.where && data[f.key] !== linked && !items?.some((o) => o.value === data[f.key])) delete data[f.key];
    return items;
  });
  return { data, options };
}

export interface PluginOption {
  value: string;
  label: string;
  color?: string | undefined;
}

/** `after_meal` → `After meal`. The label a key gets when the file names none. */
export function humanize(key: string): string {
  const s = key
    .split('_')
    .map((w) => (ACRONYMS.has(w) ? w.toUpperCase() : w))
    .join(' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const ACRONYMS = new Set(['url', 'id', 'isbn', 'imdb', 'pr', 'api']);

export function normalizeOption(o: SelectOption): PluginOption {
  return typeof o === 'string' ? { value: o, label: humanize(o) } : { value: o.value, label: o.label ?? humanize(o.value), color: o.color };
}

export function fieldLabel(f: PluginField): string {
  return f.label ?? humanize(f.key);
}

/**
 * Where a `user_editable` field's options live in `plugin.settings`. Setting
 * keys are lower_snake_case, so this one (with `:` and `.`) can't clash with
 * a setting the file declares — and it survives updates of the file.
 */
export function optionsSettingKey(collection: string, field: string): string {
  return `options:${collection}.${field}`;
}

/** Settings key for the user's "Show on Today" switch; reserved like optionsSettingKey. */
export const SHOW_ON_TODAY_KEY = 'today:on';

/** Whether the plugin's Today widget shows: the file must declare one and the user must have turned it on. */
export function showsOnToday(manifest: PluginManifest, settings: Record<string, unknown> | undefined): boolean {
  return manifest.today !== undefined && settings?.[SHOW_ON_TODAY_KEY] === true;
}

/**
 * Settings key for an app's place among the Today cards; reserved like
 * SHOW_ON_TODAY_KEY. Kept in the app's own settings so it syncs with the app
 * and survives updates of its file.
 */
export const TODAY_ORDER_KEY = 'today:order';

function todayOrderOf(app: { settings?: Record<string, unknown> | undefined }): number | null {
  const v = app.settings?.[TODAY_ORDER_KEY];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * Today's apps in the user's order. Apps never placed (new installs, or from
 * before ordering existed) follow the placed ones, oldest first, which is the
 * order Today used to show.
 */
export function sortTodayApps<T extends { createdAt: string; settings?: Record<string, unknown> | undefined }>(apps: readonly T[]): T[] {
  return [...apps].sort((a, b) => {
    const oa = todayOrderOf(a);
    const ob = todayOrderOf(b);
    if (oa !== null && ob !== null && oa !== ob) return oa - ob;
    if (oa !== null && ob === null) return -1;
    if (oa === null && ob !== null) return 1;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

/**
 * The positions to store after a reorder: each id's index, for the apps whose
 * stored position differs. Writing only those keeps a move from touching (and
 * re-syncing) every app.
 */
export function todayOrderChanges(
  orderedIds: readonly string[],
  apps: readonly { id: string; settings?: Record<string, unknown> | undefined }[],
): { id: string; order: number }[] {
  const byId = new Map(apps.map(a => [a.id, a]));
  const changes: { id: string; order: number }[] = [];
  orderedIds.forEach((id, order) => {
    const app = byId.get(id);
    if (app && todayOrderOf(app) !== order) changes.push({ id, order });
  });
  return changes;
}

// ─── Manual order ────────────────────────────────────────────────────────────

/**
 * Where a record sits in a `sort: manual` list or board column, kept in its
 * own data so it syncs, backs up and exports with it. Field keys start with a
 * letter, so this one can't clash with a field the file declares.
 */
export const POSITION_KEY = '_position';

export function recordPosition(r: { data: Record<string, unknown> }): number | null {
  const v = r.data[POSITION_KEY];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * Records in their manual order. Records never moved (new ones, or from before
 * the file asked for a manual order) come first, newest on top, the order a
 * list shows by default; then the moved ones by position.
 */
export function sortByPosition<T extends { id: string; created_at: string; data: Record<string, unknown> }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => {
    const pa = recordPosition(a);
    const pb = recordPosition(b);
    if (pa === null && pb === null) return b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id);
    if (pa === null) return -1;
    if (pb === null) return 1;
    return pa - pb || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
  });
}

/** How a list or board orders its records: by a field, or `manual`. */
export type RecordSort = 'manual' | { field: string; order?: 'asc' | 'desc' | undefined } | undefined;

/** A record's value of a field as the views read it (to sort, filter, group or show): built-in timestamps, then data, then the field's default. */
export function recordSortValue(c: PluginCollection, r: PluginRecord, key: string): unknown {
  if (key === 'created_at') return r.created_at;
  if (key === 'updated_at') return r.updated_at;
  // Built in only for the kind that owns them: an item may declare its own `day`.
  if (key === 'occurred_at' && c.kind === 'event') return r.occurred_at ?? undefined;
  if (key === 'day' && c.kind === 'daily') return r.day ?? undefined;
  const v = r.data[key];
  return v !== undefined ? v : c.fields.find((f) => f.key === key)?.default;
}

/** Records in a list's order: manual, by a field, or newest first when none is given. */
export function sortRecords(c: PluginCollection, rows: readonly PluginRecord[], sort: RecordSort): PluginRecord[] {
  if (sort === 'manual') return sortByPosition(rows);
  const field = sort?.field ?? 'created_at';
  const dir = (sort?.order ?? (sort ? 'asc' : 'desc')) === 'asc' ? 1 : -1;
  const key = (r: PluginRecord): string | number => {
    const v = recordSortValue(c, r, field);
    return typeof v === 'number' ? v : typeof v === 'string' ? v.toLowerCase() : '';
  };
  return [...rows].sort((a, b) => {
    const x = key(a);
    const y = key(b);
    // Ties by id, so every client puts equal rows in the same order.
    return x < y ? -dir : x > y ? dir : a.id.localeCompare(b.id);
  });
}

/** Same `where`, whatever the key order. */
function sameWhere(a: Where | undefined, b: Where | undefined): boolean {
  const norm = (w: Where | undefined): string => JSON.stringify(Object.keys(w ?? {}).sort().map((k) => [k, (w as Record<string, unknown>)[k]]));
  return norm(a) === norm(b);
}

/**
 * The order a Today `list` widget shows its records in: the one the app's own
 * list of that collection uses, so a board dragged to the top in the app is on
 * top on Today too. The list showing the same records (its `filter` is the
 * widget's `where`) wins; else a manual one (its order is the one the user
 * chose); else the first. No list of the collection: newest first, a list's
 * default, so every client shows the same rows in the same order.
 */
export function todayListSort(manifest: PluginManifest, collection: string, where?: Where): RecordSort {
  const lists = manifest.views.flatMap((v) => v.blocks).flatMap((b) => (b.type === 'list' && b.collection === collection ? [b] : []));
  const same = lists.find((b) => sameWhere(b.filter, where));
  if (same) return same.sort;
  return lists.find((b) => b.sort === 'manual')?.sort ?? lists[0]?.sort;
}

/**
 * Where a dragged record would land among records shown top to bottom, by the
 * pointer's height: the slot before the first record whose middle is below it,
 * or after the last. Works anywhere over the list, between records or below
 * them, so a drop always goes where the pointer is now.
 */
export function dropSlot(middles: readonly number[], y: number): number {
  const i = middles.findIndex((m) => y < m);
  return i === -1 ? middles.length : i;
}

/** Closer than this, two positions have no room between them: renumber. */
const MIN_GAP = 1e-6;

/**
 * The positions to store after moving `id` to `index` of `list` (a list or
 * one board column, in the order shown; `id` may come from another column).
 * Usually only the moved record changes: it takes a position between its new
 * neighbours. When they leave no room, or some records were never placed, the
 * whole list is renumbered, and only positions that differ are returned.
 */
export function positionChanges(
  list: readonly { id: string; data: Record<string, unknown> }[],
  id: string,
  index: number,
): { id: string; position: number }[] {
  const others = list.filter((r) => r.id !== id);
  const at = Math.max(0, Math.min(index, others.length));
  const prev = others[at - 1];
  const next = others[at];
  const placed = others.every((r) => recordPosition(r) !== null);
  if (placed) {
    const p = prev ? recordPosition(prev)! : null;
    const n = next ? recordPosition(next)! : null;
    const pos = p !== null && n !== null ? (p + n) / 2 : p !== null ? p + 1 : n !== null ? n - 1 : 0;
    if ((p === null || pos - p > MIN_GAP) && (n === null || n - pos > MIN_GAP)) return [{ id, position: pos }];
  }
  const order = others.map((r) => r.id);
  order.splice(at, 0, id);
  const byId = new Map(list.map((r) => [r.id, r]));
  const changes: { id: string; position: number }[] = [];
  order.forEach((x, position) => {
    const r = byId.get(x);
    if (x === id || !r || recordPosition(r) !== position) changes.push({ id: x, position });
  });
  return changes;
}

function isOptionList(v: unknown): v is PluginOption[] {
  return Array.isArray(v) && v.length > 0 && v.every((o) => o !== null && typeof o === 'object' && typeof (o as PluginOption).value === 'string' && typeof (o as PluginOption).label === 'string');
}

/** A select field's options: the user's, when the field is `user_editable` and they set some, else the file's. */
export function fieldOptions(collection: string, field: PluginField, settings: Record<string, unknown> | undefined): PluginOption[] {
  if (field.user_editable) {
    const own = settings?.[optionsSettingKey(collection, field.key)];
    if (isOptionList(own)) return own;
  }
  return (field.options ?? []).map(normalizeOption);
}

// ─── Records ─────────────────────────────────────────────────────────────────

/** Starting data for a new record: each field's default, then `set` on top. */
export function initialRecordData(c: PluginCollection, set: Record<string, unknown> = {}): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const f of c.fields) {
    if (f.default !== undefined) data[f.key] = Array.isArray(f.default) ? [...f.default] : f.default;
  }
  return { ...data, ...set };
}

function isEmpty(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
}

/**
 * Required fields still empty in `data`, in file order. A field the record
 * predates reads its default, as the evaluator does.
 */
export function missingFields(c: PluginCollection, data: Record<string, unknown>): PluginField[] {
  return c.fields.filter((f) => !f.optional && isEmpty(data[f.key] === undefined ? f.default : data[f.key]));
}

/**
 * Applies the manifest's `rules` to a record being written and returns its
 * data. A rule fires when the record starts matching its `when` — on create,
 * or when an edit makes it match — so marking a book read stamps
 * `finished_on` once, and editing the book later doesn't move the date.
 * `only_if_empty` leaves set fields alone.
 *
 * `prev` and `next` are the real records, dates included; `ctx.records` holds
 * the plugin's stored records, so `$references` in `set` see the whole
 * collection with this write in place of the stored version.
 */
export function applyRules(
  manifest: PluginManifest,
  prev: PluginRecord | undefined,
  next: PluginRecord,
  ctx: EvalContext,
): Record<string, unknown> {
  const rules = (manifest.rules ?? []).filter((r) => r.collection === next.collection);
  if (rules.length === 0) return next.data;

  const others = ctx.records.filter((r) => r.id !== next.id);
  const nextEval = createEvaluator(manifest, { ...ctx, records: [...others, next] });
  const prevEval = prev ? createEvaluator(manifest, { ...ctx, records: [...others, prev] }) : undefined;
  const matches = (ev: PluginEvaluator, id: string, when: Where) => ev.records(next.collection, when).some((r) => r.id === id);

  const out = { ...next.data };
  const fields = manifest.collections.find((c) => c.key === next.collection)?.fields ?? [];
  // A field the record predates reads its default, as the evaluator does.
  const effective = (key: string) => (out[key] !== undefined ? out[key] : fields.find((f) => f.key === key)?.default);
  for (const rule of rules) {
    if (!matches(nextEval, next.id, rule.when)) continue;
    if (prev && prevEval && matches(prevEval, prev.id, rule.when)) continue;
    for (const [key, v] of Object.entries(rule.set)) {
      if (rule.only_if_empty && !isEmpty(effective(key))) continue;
      out[key] = typeof v === 'string' && v.startsWith('$') ? nextEval.value(v) : v;
    }
  }
  return out;
}

// ─── Reports ─────────────────────────────────────────────────────────────────

/**
 * How a `{$name}` reads inside a template. A `delta` is a fraction, so it
 * reads as a signed percent ("-12%"); everything else as a plain value.
 */
export function templateFormat(manifest: PluginManifest, now: string): (v: PluginValue, name: string) => string {
  return (v, name) => {
    const expr = manifest.computed?.[name];
    const share = expr && 'calendar' in expr && (expr.show ?? 'progress') === 'progress';
    return formatStat(v, expr && 'delta' in expr ? 'percent' : share ? 'share' : undefined, now);
  };
}

/** A plugin's lines for a report: each `daily_report` / `weekly_report` hook's template, filled in. */
export function reportLines(manifest: PluginManifest, on: 'daily_report' | 'weekly_report', evaluator: PluginEvaluator, now: string): string[] {
  const format = templateFormat(manifest, now);
  return (manifest.hooks ?? []).flatMap((h) => ('line' in h && h.on === on ? [evaluator.template(h.line, format)] : []));
}

// ─── Formatting ──────────────────────────────────────────────────────────────

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** `95` minutes → `1h 35m`. Duration fields hold minutes. */
export function formatMinutes(min: number): string {
  const m = Math.round(min);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 === 0 ? `${h}h` : `${h}h ${m % 60}m`;
}

function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, '');
}

/**
 * How a value reads in a stat. `now` is an ISO timestamp, passed in so the
 * output is deterministic. Missing values read `—`.
 */
export function formatStat(v: PluginValue, format: StatFormat = 'number', now: string): string {
  if (v === null || v === undefined) return '—';
  if (Array.isArray(v)) return v.every((x) => typeof x === 'string') ? v.join(', ') : '—';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';

  switch (format) {
    case 'number':
      return typeof v === 'number' ? formatNumber(v) : v;
    case 'percent': {
      if (typeof v !== 'number') return v;
      const pct = Math.round(v * 100);
      return `${pct > 0 ? '+' : ''}${pct}%`;
    }
    case 'share':
      return typeof v === 'number' ? `${Math.round(v * 1000) / 10}%` : v;
    case 'days':
      return typeof v === 'number' ? plural(v, 'day', 'days') : v;
    case 'duration':
      return typeof v === 'number' ? formatMinutes(v) : v;
    case 'date': {
      if (typeof v !== 'string') return formatNumber(v);
      const d = new Date(v.length === 10 ? `${v}T00:00:00Z` : v);
      return Number.isNaN(d.getTime()) ? v : d.toLocaleDateString('en', { month: 'short', day: 'numeric', year: 'numeric', timeZone: v.length === 10 ? 'UTC' : undefined });
    }
    case 'time_ago': {
      if (typeof v !== 'string') return formatNumber(v);
      const then = new Date(v.length === 10 ? `${v}T00:00:00Z` : v).getTime();
      if (Number.isNaN(then)) return v;
      const min = Math.floor((new Date(now).getTime() - then) / 60_000);
      if (min < 1) return 'just now';
      if (min < 60) return `${min}m ago`;
      if (min < 60 * 24) return `${formatMinutes(min)} ago`;
      return `${plural(Math.floor(min / (60 * 24)), 'day', 'days')} ago`;
    }
  }
}

// ─── Records that point at records ───────────────────────────────────────────

/** What names a record: its collection's `title_field`, else its first text field. */
export function recordTitle(manifest: PluginManifest, record: PluginRecord): string {
  const c = manifest.collections.find((x) => x.key === record.collection);
  const key = c?.title_field ?? c?.fields.find((f) => f.type === 'text')?.key;
  const v = key ? record.data[key] : undefined;
  return typeof v === 'string' && v.trim() ? v : 'Untitled';
}

/**
 * A record and everything that belongs to it: records whose `ref` fields
 * point at it, and theirs in turn. Deleting an issue deletes its cards.
 */
export function cascadeIds(manifest: PluginManifest, records: readonly PluginRecord[], id: string): string[] {
  const refs = manifest.collections.flatMap((c) => c.fields.filter((f) => f.type === 'ref').map((f) => ({ collection: c.key, field: f.key })));
  const out = new Set([id]);
  const queue = [id];
  while (queue.length > 0) {
    const parent = queue.shift()!;
    for (const r of records) {
      if (r.deleted_at || out.has(r.id)) continue;
      if (refs.some((x) => x.collection === r.collection && r.data[x.field] === parent)) {
        out.add(r.id);
        queue.push(r.id);
      }
    }
  }
  return [...out];
}
