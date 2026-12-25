import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeApp } from './app-description.ts';

const app = {
  app_id: 'a0bc17bd-0dcf-4d86-b1ea-0a0a9c302ce1', slug: 'my-app',
  manifest: {
    schema_version: 1, id: 'my-app', name: 'My App', version: '1.0.0',
    views: [{ id: 'main', blocks: [{ type: 'text', text: 'Not part of the description' }] }],
    collections: [{ key: 'items', kind: 'item', fields: [
      { key: 'name', type: 'text' },
      { key: 'state', type: 'select', options: ['ready'], user_editable: true },
      { key: 'minutes', type: 'duration', min: 0, default: 10 },
      { key: 'tags', type: 'tags', optional: true },
    ] }],
  },
  option_overrides: { 'options:items.state': [{ value: 'later', label: 'Later', extra: 'discard' }] },
};

test('describes the effective collection schema, not the raw app or settings', () => {
  const description = describeApp(app);
  assert.equal(description.app_id, app.app_id);
  assert.equal(description.name, 'My App');
  assert.deepEqual(description.collections, [{
    key: 'items', kind: 'item', title_field: null,
    options: { state: [{ label: 'Later', value: 'later' }] },
    record_schema: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object', additionalProperties: false, required: ['name', 'state'],
      properties: {
        name: { title: 'Name', type: 'string', pattern: '\\S' },
        state: { title: 'State', type: 'string', enum: ['later'] },
        minutes: { title: 'Minutes', type: 'number', minimum: 0, default: 10, description: 'Unit: minutes.' },
        tags: { title: 'Tags', type: 'array', items: { type: 'string' } },
      },
    },
  }]);
  assert.equal(description.manifest, undefined);
  assert.equal(description.option_overrides, undefined);
  // The user's habit connection never reaches an agent.
  assert.ok(!JSON.stringify(describeApp({ ...app, settings: { 'habit:link': 'habit-id-123' } })).includes('habit-id-123'));
});

test('exposes untrusted App author descriptions separately from record schema', () => {
  const base = app.manifest.collections[0]!;
  const described = describeApp({ ...app, manifest: { ...app.manifest, collections: [{ ...base,
    description: 'One item per book', fields: base.fields.map(f => f.key === 'name' ? { ...f, description: 'The title on the cover' } : f),
  }] } });
  const [collection] = described.collections as Record<string, unknown>[];
  assert.equal(collection?.author_description, 'One item per book');
  assert.deepEqual(collection?.author_field_descriptions, { name: 'The title on the cover' });
  assert.deepEqual(collection?.record_schema, (describeApp(app).collections as Record<string, unknown>[])[0]?.record_schema);
});

test('rejects invalid or mismatched manifests without echoing raw input', () => {
  assert.throws(() => describeApp({ ...app, slug: 'wrong-slug' }), /unsupported Pomodoso App/);
  assert.throws(() => describeApp({ ...app, manifest: { dangerous: 'raw-value' } }), /unsupported Pomodoso App/);
});

// ─── appRecords: label enrichment ────────────────────────────────────────────

import { appRecords } from './app-description.ts';

const recordsApp = {
  app_id: 'a0bc17bd-0dcf-4d86-b1ea-0a0a9c302ce1',
  slug: 'my-app',
  manifest: {
    schema_version: 1, id: 'my-app', name: 'My App', version: '1.0.0',
    views: [{ id: 'main', blocks: [{ type: 'text', text: 'x' }] }],
    collections: [{ key: 'items', kind: 'item', fields: [
      { key: 'name', type: 'text' },
      { key: 'state', type: 'select', options: ['ready', 'done'], user_editable: true },
      { key: 'tags', type: 'multiselect', options: ['a', 'b', 'c'] },
    ] }],
  },
  // User renamed: ready→"Set", done→"Finished"
  option_overrides: { 'options:items.state': [{ value: 'ready', label: 'Set' }, { value: 'done', label: 'Finished' }] },
  collection: 'items',
  records: [
    { id: 'r1', created_at: '2028-01-01T00:00:00Z', updated_at: '2028-01-01T00:00:00Z',
      data: { name: 'Item A', state: 'ready', tags: ['a', 'b'] } },
    { id: 'r2', created_at: '2028-01-02T00:00:00Z', updated_at: '2028-01-02T00:00:00Z',
      data: { name: 'Item B', state: 'done', tags: ['c'] } },
  ],
};

test('appRecords enriches select fields with effective labels in a separate labels object', () => {
  const result = appRecords(recordsApp);
  assert.ok(Array.isArray(result.records));
  const [r1, r2] = result.records as Array<Record<string, unknown>>;
  // data is unchanged: value only, no injected _label keys that could clash with real fields
  assert.equal((r1!.data as Record<string, unknown>).state, 'ready');
  assert.equal((r1!.data as Record<string, unknown>).state_label, undefined);
  assert.deepEqual((r1!.data as Record<string, unknown>).tags, ['a', 'b']);
  // labels live in a separate top-level key
  assert.equal((r1!.labels as Record<string, unknown>).state, 'Set');
  assert.equal((r2!.labels as Record<string, unknown>).state, 'Finished');
  // multiselect: array of labels; tags have no overrides so humanized manifest labels
  assert.deepEqual((r1!.labels as Record<string, unknown>).tags, ['A', 'B']);
});

test('appRecords: without option_overrides key, labels are omitted entirely', () => {
  // If the backend did not send option_overrides we can't know the user's labels,
  // so we must not emit labels at all (old backend compat).
  const { option_overrides: _o, ...noOverrides } = recordsApp;
  const result = appRecords(noOverrides);
  const [r1] = result.records as Array<Record<string, unknown>>;
  assert.equal((r1!.data as Record<string, unknown>).state, 'ready');
  assert.equal(r1!.labels, undefined);
});

test('appRecords: option_overrides: {} (empty) still emits labels via manifest defaults', () => {
  // Empty overrides = no user customisation; falls back to manifest option labels.
  const withEmptyOverrides = { ...recordsApp, option_overrides: {} };
  const result = appRecords(withEmptyOverrides);
  const [r1] = result.records as Array<Record<string, unknown>>;
  // humanize('ready') = 'Ready'
  assert.equal((r1!.labels as Record<string, unknown>).state, 'Ready');
});

test('appRecords: labels key is absent when there are no select/multiselect fields', () => {
  const textOnly = { ...recordsApp,
    manifest: { ...recordsApp.manifest, collections: [{ key: 'items', kind: 'item',
      fields: [{ key: 'name', type: 'text' }] }] },
    records: [{ id: 'r1', created_at: '2028-01-01T00:00:00Z', updated_at: '2028-01-01T00:00:00Z', data: { name: 'x' } }],
  };
  const result = appRecords(textOnly);
  const [r] = result.records as Array<Record<string, unknown>>;
  assert.equal(r!.labels, undefined);
});
