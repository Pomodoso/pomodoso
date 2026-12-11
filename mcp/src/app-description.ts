import { fieldLabel, fieldOptions, missingFields, recordTitle, validatePluginData, type PluginCollection, type PluginField } from '@pomodoso/types/plugins';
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
  const records = data.records.map((value: unknown) => {
    const { id, day, occurred_at, created_at, updated_at, data: input } = object(value);
    if (typeof id !== 'string' || typeof created_at !== 'string') throw new AgentApiError('Invalid app record.');
    const row = object(input);
    const fields = Object.fromEntries(collection.fields.filter(f => Object.hasOwn(row, f.key)).map(f => [f.key, row[f.key]]));
    return { id, day, occurred_at, created_at, updated_at, data: fields,
      title: recordTitle(manifest, { id, collection: collection.key, created_at, data: fields }) };
  });
  return { app_id: data.app_id, collection: collection.key, records, next_after_id: data.next_after_id };
}
