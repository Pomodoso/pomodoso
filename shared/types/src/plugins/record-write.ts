import { PLUGIN_VALUES_MAX_BYTES } from './catalog.ts';
import type { EvalContext, PluginRecord } from './compute.ts';
import type { PluginIssue } from './issues.ts';
import type { PluginField, PluginManifest } from './manifest.ts';
import { applyRules, fieldOptions, initialRecordData, missingFields } from './view.ts';
import { z } from './zod.ts';

const date = z.iso.date();
const uuid = z.uuid();

type Data = Record<string, unknown>;

export type RecordLink = { field: string; id: string; collection?: string };
export type PreparedRecordData =
  | { ok: true; data: Data; links: RecordLink[] }
  | { ok: false; issues: PluginIssue[] };

/** A single option as seen by the caller (value + label only). */
export type OptionRef = { value: string; label: string };

/** Error detail for a single select/multiselect field that could not be resolved. */
export type SelectError = {
  /** 'ambiguous' when the input matches both a value and a different label (or several labels). */
  kind: 'ambiguous' | 'unknown';
  field: string;
  input: string;
  options: OptionRef[];
};

export type ResolveSelectResult =
  | { ok: true; patch: Data }
  | { ok: false; errors: SelectError[] };

/**
 * Translates label inputs to their canonical values for every select and
 * multiselect field in a write patch, using the installation's effective
 * options (with user overrides from ctx.settings).
 *
 * Rules (per field):
 * - If the input already matches a value exactly → keep as-is.
 * - If the input (trimmed, case-insensitive) matches exactly one label → use
 *   that value.
 * - If the input is ambiguous (matches a value AND a different option's label,
 *   or matches multiple labels) → return an error listing the options.
 * - Non-select fields are passed through unchanged.
 */
export function resolveSelectInputs(
  manifest: PluginManifest, ctx: EvalContext, collection: string, patch: Data,
): ResolveSelectResult {
  const c = manifest.collections.find(row => row.key === collection);
  if (!c) return { ok: true, patch };
  const selectErrors: SelectError[] = [];
  const resolved: Data = {};
  for (const [k, v] of Object.entries(patch)) {
    const field = c.fields.find(f => f.key === k);
    if (!field || (field.type !== 'select' && field.type !== 'multiselect')) {
      resolved[k] = v;
      continue;
    }
    const options = fieldOptions(collection, field, ctx.settings);
    if (field.type === 'select') {
      resolved[k] = resolveOne(k, v, options, selectErrors);
    } else {
      // multiselect: each element is resolved independently
      if (!Array.isArray(v)) { resolved[k] = v; continue; }
      const items: string[] = [];
      let hadError = false;
      for (let i = 0; i < v.length; i++) {
        const r = resolveOne(k, v[i], options, selectErrors);
        if (selectErrors.length > 0 && !hadError) hadError = true;
        if (!hadError) items.push(r as string);
      }
      if (!hadError) resolved[k] = items;
    }
  }
  if (selectErrors.length) return { ok: false, errors: selectErrors };
  return { ok: true, patch: resolved };
}

function resolveOne(
  field: string,
  input: unknown,
  options: ReturnType<typeof fieldOptions>,
  errors: SelectError[],
): unknown {
  if (typeof input !== 'string') return input;

  // Collect every option whose value or normalised label matches the input.
  // Resolution is unambiguous only when every match points to the same option.
  // Example: values todo/doing/done/backlog, labels Backlog/To do/In progress/Done.
  //   input="done"  → value match on 'done' (In progress) AND label match on
  //                   'backlog' (Done→done) → different options → ERROR ambiguous.
  //   input="todo"  → value match on 'todo' only → OK.
  //   input="Backlog" → no value match (case-sensitive); label match on 'todo' only → OK.
  const trimmed = input.trim();
  const normalised = trimmed.toLowerCase();
  const matches = options.filter(
    o => o.value === trimmed || o.label.trim().toLowerCase() === normalised,
  );

  // All matches must resolve to the same value.
  const uniqueValues = new Set(matches.map(o => o.value));
  if (uniqueValues.size === 1) return matches[0]!.value;

  const opts: OptionRef[] = options.map(o => ({ value: o.value, label: o.label }));
  errors.push({ kind: uniqueValues.size > 1 ? 'ambiguous' : 'unknown', field, input, options: opts });
  return input;
}

function webUrl(value: unknown, secure: boolean): boolean {
  if (typeof value !== 'string' || value.length > 2000) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || (!secure && url.protocol === 'http:')) && !url.username && !url.password;
  } catch { return false; }
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(v => typeof v === 'string');
}

function accepts(collection: string, field: PluginField, value: unknown, ctx: EvalContext): boolean {
  const inRange = (min?: number, max?: number) => typeof value === 'number' && Number.isFinite(value)
    && (min === undefined || value >= min) && (max === undefined || value <= max);
  const allowed = () => new Set(fieldOptions(collection, field, ctx.settings).map(o => o.value));
  switch (field.type) {
    case 'text': return typeof value === 'string' && value.length <= 2000;
    case 'longtext': return typeof value === 'string' && value.length <= 20000;
    case 'number': case 'duration': return inRange(field.min, field.max);
    case 'scale': case 'rating': return inRange(field.min ?? 1, field.max ?? 5);
    case 'boolean': return typeof value === 'boolean';
    case 'date': return date.safeParse(value).success;
    case 'url': return webUrl(value, false);
    case 'image_url': return webUrl(value, true);
    case 'ref': case 'task': return uuid.safeParse(value).success;
    case 'select': return typeof value === 'string' && allowed().has(value);
    case 'multiselect': {
      const options = allowed();
      return isStringList(value) && value.every(v => options.has(v));
    }
    case 'tags': return isStringList(value);
  }
}

function same(a: unknown, b: unknown): boolean {
  return a === b || (isStringList(a) && isStringList(b) && a.length === b.length && a.every((v, i) => v === b[i]));
}

/** Prepare an explicit patch against a validated manifest. This has no I/O:
 * the caller must authorize the App and target record, and check returned
 * links against live database rows in the same write transaction. Never accept
 * arbitrary record keys. Preserve retired keys and existing bookkeeping.
 */
export function prepareRecordData(
  manifest: PluginManifest, ctx: EvalContext, identity: Omit<PluginRecord, 'data'>,
  patch: Data, previous?: PluginRecord,
): PreparedRecordData {
  const c = manifest.collections.find(row => row.key === identity.collection);
  if (!c || (previous && (previous.id !== identity.id || previous.collection !== c.key))) {
    return { ok: false, issues: [{ path: 'collection', message: 'Unknown or mismatched collection' }] };
  }
  const fields = new Map(c.fields.map(f => [f.key, f]));
  const issues: PluginIssue[] = [];
  const before = previous?.data ?? {};
  const next = previous ? { ...before } : initialRecordData(c);
  for (const [k, v] of Object.entries(patch)) {
    const field = fields.get(k);
    if (!field) { issues.push({ path: k, message: 'Field is not declared by this collection' }); continue; }
    if (v === null) delete next[k];
    else if (!accepts(c.key, field, v, ctx)) issues.push({ path: k, message: `Expected a valid ${field.type} value` });
    else next[k] = v;
  }
  if (issues.length) return { ok: false, issues };
  const data = applyRules(manifest, previous, { ...identity, data: next }, ctx);
  const ownFields: Data = Object.assign(Object.create(null), data);
  for (const f of missingFields(c, ownFields)) issues.push({ path: f.key, message: 'Required field is empty' });
  const links: RecordLink[] = [];
  for (const f of c.fields) {
    const value = Object.hasOwn(data, f.key) ? data[f.key] : f.default;
    const old = Object.hasOwn(before, f.key) ? before[f.key] : f.default;
    if (value === undefined || (previous && !Object.hasOwn(patch, f.key) && same(value, old))) continue;
    if (!accepts(c.key, f, value, ctx)) {
      issues.push({ path: f.key, message: `Default or rule did not yield a valid ${f.type} value` });
    } else if (typeof value === 'string' && (f.type === 'ref' || f.type === 'task')) {
      links.push(f.type === 'ref' && f.collection !== undefined
        ? { field: f.key, id: value, collection: f.collection }
        : { field: f.key, id: value });
    }
  }
  if (issues.length) return { ok: false, issues };
  if (new TextEncoder().encode(JSON.stringify(data)).length > PLUGIN_VALUES_MAX_BYTES) {
    return { ok: false, issues: [{ path: 'data', message: 'Record exceeds the App data limit' }] };
  }
  return { ok: true, data, links };
}
