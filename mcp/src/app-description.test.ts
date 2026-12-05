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
