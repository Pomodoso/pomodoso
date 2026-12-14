import { fieldLabel, fieldOptions, missingFields, recordTitle, validatePluginData, type PluginCollection, type PluginField, type PluginOption } from '@pomodoso/types/plugins';
import { AgentApiError, type AgentData } from './agent-api.ts';

type Schema = Record<string, unknown>;

function numberSchema(minimum?: number, maximum?: number): Schema {
  return { type: 'number', ...(minimum === undefined ? {} : { minimum }), ...(maximum === undefined ? {} : { maximum }) };
}

function fieldSchema(collection: string, field: PluginField, options: AgentData, required: boolean): Schema {
  const choiceSchema = () => {
    const values = [...new Set(fieldOptions(collection, field, options).map(o => o.value))];
    return { type: 'string', ...(values.length > 0 ? { enum: values } : { not: {} }) };
  };
  switch (field.type) {
    case 'text': case 'longtext':
      return { type: 'string', ...(required ? { pattern: '\\S' } : {}) };
    case 'date': return { type: 'string', format: 'date' };
    case 'url': case 'image_url': return { type: 'string', format: 'uri', pattern: '^https?://' };
    case 'number': case 'duration': return numberSchema(field.min, field.max);
    case 'rating': case 'scale': return numberSchema(field.min ?? 1, field.max ?? 5);
    case 'boolean': return { type: 'boolean' };
    case 'select': return choiceSchema();
    case 'multiselect': return { type: 'array', ...(required ? { minItems: 1 } : {}), items: choiceSchema() };
    case 'tags': return { type: 'array', ...(required ? { minItems: 1 } : {}), items: { type: 'string' } };
    case 'ref': return { type: 'string', format: 'uuid', description: `Record ID in collection ${field.collection}.` };
    case 'task': return { type: 'string', format: 'uuid', description: 'Pomodoso task ID.' };
  }
}

function recordSchema(collection: PluginCollection, overrides: AgentData) {
  const required = missingFields(collection, {}).map(f => f.key);
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object', additionalProperties: false, required,
    properties: Object.fromEntries(collection.fields.map(f => [f.key, {
      title: fieldLabel(f), ...fieldSchema(collection.key, f, overrides, !f.optional),
      ...(f.default === undefined ? {} : { default: f.default }),
      ...(f.unit ? { description: `Unit: ${f.unit}.` } : f.type === 'duration' ? { description: 'Unit: minutes.' } : {}),
    }])),
  };
}

/** Interpret only validated catalog data. Do not copy raw manifests, render
 * views, or pass generic app settings or hooks to the MCP caller. */
function installedManifest(data: AgentData) {
  const parsed = validatePluginData(data.manifest);
  if (!parsed.ok || parsed.manifest.id !== data.slug) {
    throw new AgentApiError('This installation has an unsupported Pomodoso App manifest.');
  }
  return parsed.manifest;
}

export function describeApp(data: AgentData): AgentData {
  const m = installedManifest(data);
  const options = typeof data.option_overrides === 'object' && data.option_overrides !== null && !Array.isArray(data.option_overrides)
    ? data.option_overrides as AgentData : {};
  return {
    app_id: data.app_id, slug: m.id, name: m.name, version: m.version, description: m.description ?? null,
    collections: m.collections.map(c => ({ key: c.key, kind: c.kind, title_field: c.title_field ?? null,
      ...(c.description === undefined ? {} : { author_description: c.description }),
      ...(c.fields.some(f => f.description !== undefined) ? { author_field_descriptions: Object.fromEntries(
        c.fields.filter(f => f.description !== undefined).map(f => [f.key, f.description])) } : {}),
      options: Object.fromEntries(c.fields.filter(f => f.type === 'select' || f.type === 'multiselect')
        .map(f => [f.key, fieldOptions(c.key, f, options).map(({ label, value }) => ({ label, value }))])),
      record_schema: recordSchema(c, options),
    })),
    computed_keys: Object.keys(m.computed ?? {}),
    has_today_widget: m.today !== undefined,
  };
}

function object(input: unknown): AgentData {
  if (typeof input === 'object' && input !== null && !Array.isArray(input)) return input as AgentData;
  throw new AgentApiError('Invalid app records response.');
}

export function appRecords(data: AgentData): AgentData {
  const manifest = installedManifest(data);
  const collection = manifest.collections.find(c => c.key === data.collection);
  if (!collection || !Array.isArray(data.records)) throw new AgentApiError('Invalid app records response.');
  // Only emit labels when the backend sent option_overrides. Without it we
  // can't distinguish "no user overrides" from "old backend that never sends
  // the field" — in the latter case fieldOptions would fall back to manifest
  // defaults and emit labels that might not match what the user configured.
  const hasOverrides = Object.hasOwn(data, 'option_overrides');
  const options = hasOverrides && typeof data.option_overrides === 'object' && data.option_overrides !== null && !Array.isArray(data.option_overrides)
    ? data.option_overrides as AgentData : {};
  // Build a lookup map: for each select/multiselect field, value → label.
  const selectFields = new Map<string, Map<string, string>>();
  if (hasOverrides) for (const f of collection.fields) {
    if (f.type === 'select' || f.type === 'multiselect') {
      const opts: PluginOption[] = fieldOptions(collection.key, f, options);
      selectFields.set(f.key, new Map(opts.map(o => [o.value, o.label])));
    }
  }
  const records = data.records.map((value: unknown) => {
    const { id, day, occurred_at, created_at, updated_at, data: input } = object(value);
    if (typeof id !== 'string' || typeof created_at !== 'string') throw new AgentApiError('Invalid app record.');
    const row = object(input);
    const fields: Record<string, unknown> = {};
    // labels lives in a separate top-level key so it can never clash with a
    // manifest field that happens to be named e.g. "status_label".
    const labels: Record<string, unknown> = {};
    for (const f of collection.fields) {
      if (!Object.hasOwn(row, f.key)) continue;
      const v = row[f.key];
      fields[f.key] = v;
      const lookup = selectFields.get(f.key);
      if (lookup) {
        if (f.type === 'select' && typeof v === 'string') {
          const lbl = lookup.get(v);
          if (lbl !== undefined) labels[f.key] = lbl;
        } else if (f.type === 'multiselect' && Array.isArray(v)) {
          // Omit items whose value has no label (retired or unknown) rather than
          // returning the raw id as if it were a label — mirrors select behaviour.
          const resolved = v.flatMap(item => {
            if (typeof item !== 'string') return [];
            const l = lookup.get(item);
            return l !== undefined ? [l] : [];
          });
          if (resolved.length > 0) labels[f.key] = resolved;
        }
      }
    }
    return { id, day, occurred_at, created_at, updated_at, data: fields,
      ...(Object.keys(labels).length > 0 ? { labels } : {}),
      title: recordTitle(manifest, { id, collection: collection.key, created_at, data: fields }) };
  });
  return { app_id: data.app_id, collection: collection.key, records, next_after_id: data.next_after_id };
}
