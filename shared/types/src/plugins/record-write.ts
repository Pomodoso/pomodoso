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
