import { z } from 'zod';
import { cascadeIds, createEvaluator, dailyRecordId, prepareRecordData, resolveSelectInputs, reportLines, validatePluginData, type EvalContext } from '@pomodoso/types/plugins';
import type { SelectError } from '@pomodoso/types/plugins';

// Private process protocol, not an MCP tool or public HTTP endpoint. The Rust
// caller supplies the authorized snapshot, identity, clock and account settings.
const day = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const uuid = z.uuid();
const key = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const MAX_RECORDS = 10000;
export const APP_ENGINE_INPUT_BYTES = 8 * 1024 * 1024;
export const APP_ENGINE_OUTPUT_BYTES = 256 * 1024;
const data = z.record(z.string(), z.unknown());
const identity = z.object({ id: uuid, collection: key, created_at: instant,
  updated_at: instant.optional(), day: day.nullable().optional(), occurred_at: instant.nullable().optional() });
const record = identity.extend({ data });
const context = z.object({ today: day, now: instant, timeZone: z.string().max(100), weekStart: z.number().int().min(0).max(6),
  installedOn: day, settings: data.optional(), records: z.array(record).max(MAX_RECORDS) });
const operation = z.discriminatedUnion('type', [
  z.object({ type: z.literal('write'), identity, patch: data, previous: record.optional() }),
  z.object({ type: z.literal('delete'), id: uuid }),
  z.object({ type: z.literal('values'), keys: z.array(key).min(1).max(50) }),
  z.object({ type: z.literal('report'), hook: z.enum(['daily_report', 'weekly_report']) }),
]);
const request = z.object({ app_id: uuid, slug: z.string().max(50), manifest: z.unknown(), context, operation });

export function runAppEngine(input: unknown): unknown {
  const parsed = request.safeParse(input);
  if (!parsed.success) return { ok: false, code: 'invalid_snapshot' };
  const req = parsed.data;
  const app = validatePluginData(req.manifest);
  if (!app.ok || app.manifest.id !== req.slug) return { ok: false, code: 'unsupported_manifest' };
  const ctx: EvalContext = req.context;
  const m = app.manifest;
  const op = req.operation;
  if (op.type === 'write') {
    const c = m.collections.find(c => c.key === op.identity.collection);
    const { id, day, occurred_at } = op.identity;
    if (!c || (c.kind === 'daily') !== Boolean(day) || (c.kind === 'event') !== Boolean(occurred_at)
      || (day && id !== dailyRecordId(req.app_id, c.key, day))) return { ok: false, code: 'invalid_record_identity' };
    const resolved = resolveSelectInputs(m, ctx, op.identity.collection, op.patch);
    if (!resolved.ok) return selectErrorResult(resolved.errors);
    const result = prepareRecordData(m, ctx, op.identity, resolved.patch, op.previous);
    return result.ok ? result : { ...result, code: 'invalid_record_data' };
  }
  if (op.type === 'delete') {
    if (!ctx.records.some(r => r.id === op.id)) return { ok: false, code: 'record_not_found' };
    return { ok: true, ids: cascadeIds(m, ctx.records, op.id) };
  }
  const evaluator = createEvaluator(m, ctx);
  if (op.type === 'report') return { ok: true, lines: reportLines(m, op.hook, evaluator, ctx.now) };
  if (op.keys.some(key => !Object.hasOwn(m.computed ?? {}, key))) return { ok: false, code: 'unknown_computed_key' };
  return { ok: true, values: Object.fromEntries(op.keys.map(key => [key, evaluator.computed(key)])) };
}

/**
 * Maps a list of select resolution errors to the engine output format.
 * Uses a specific code per error kind so engine.rs can surface structured
 * option data to the caller (field + options as [{value, label}]).
 */
function selectErrorResult(errors: SelectError[]): unknown {
  // Report the first field error; subsequent fields would be follow-on confusion.
  const first = errors[0]!;
  return {
    ok: false,
    code: first.kind === 'ambiguous' ? 'ambiguous_select_option' : 'unknown_select_option',
    field: first.field,
    input: first.input,
    options: first.options,
  };
}
