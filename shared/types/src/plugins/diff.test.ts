import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { requiredAppsVersion } from './apps-version.ts';
import { createEvaluator, type PluginRecord } from './compute.ts';
import { checkUpdate } from './diff.ts';
import type { PluginIssue } from './issues.ts';
import type { PluginManifest } from './manifest.ts';
import { applyMigration } from './migrate.ts';
import { parsePluginFile, validatePluginData } from './parse.ts';
import { initialRecordData, missingFields, recordSortValue } from './view.ts';

type Mutable = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- test fixtures poke at arbitrary paths

const v1 = (() => {
  const r = parsePluginFile(readFileSync(new URL('./examples/bookshelf.yaml', import.meta.url), 'utf8'));
  if (!r.ok) assert.fail(JSON.stringify(r.issues));
  // Pinned to 1.0.0, so the tests' "next" versions stay valid as the example moves on.
  return { ...r.manifest, version: '1.0.0' };
})();

/** A valid next version of bookshelf: clone v1, change it, validate it. */
function next(change: (m: Mutable) => void): PluginManifest {
  const m = structuredClone(v1) as Mutable;
  change(m);
  const r = validatePluginData(m);
  if (!r.ok) assert.fail(`next version is invalid:\n${r.issues.map((i) => `  ${i.path}: ${i.message}`).join('\n')}`);
  return r.manifest;
}

const book = (m: Mutable) => m.collections[0];
/** The main view's board block, wherever it sits. */
const board = (m: Mutable) => m.views[0].blocks.find((b: Mutable) => b.type === 'board');
/** Removes the cover field and every place that names it. */
const dropCover = (m: Mutable) => {
  book(m).fields = book(m).fields.filter((f: Mutable) => f.key !== 'cover');
  delete board(m).card.image;
  for (const b of m.views[0].blocks) if (b.prefill) delete b.prefill.cover;
};
const fieldOf = (m: Mutable, key: string) => book(m).fields.find((f: Mutable) => f.key === key);
/** Replays a migration over records written under bookshelf v1. */
const replay = (records: PluginRecord[], migrate: Parameters<typeof applyMigration>[1]) => applyMigration(records, migrate, v1);
const messages = (issues: PluginIssue[]) => issues.map((i) => i.message).join('\n');

test('reading list 1.3.0 is an additive update of 1.2.0 that keeps its records', () => {
  const r = parsePluginFile(readFileSync(new URL('./examples/reading-list.yaml', import.meta.url), 'utf8'));
  if (!r.ok) assert.fail(JSON.stringify(r.issues));
  const latest = { ...r.manifest, version: '1.3.0' };
  // 1.2.0: `url` was required and saving the current tab was the only way to add.
  const old = structuredClone(latest) as Mutable;
  old.version = '1.2.0';
  delete old.collections[0].fields.find((f: Mutable) => f.key === 'url').optional;
  old.views[0].blocks = old.views[0].blocks.filter((b: Mutable) => b.type !== 'add-button' || b.prefill);
  const prev = validatePluginData(old);
  if (!prev.ok) assert.fail(JSON.stringify(prev.issues));

  const update = checkUpdate(prev.manifest, latest);
  assert.equal(update.kind, 'additive');
  assert.deepEqual(update.issues, []);
  assert.equal(update.migrates, false);
  assert.equal(requiredAppsVersion(latest), requiredAppsVersion(prev.manifest));

  const saved: PluginRecord = { id: 'a', collection: 'link', created_at: '2026-10-01T00:00:00Z', data: { url: 'https://a', title: 'A' } };
  const paper: PluginRecord = { id: 'b', collection: 'link', created_at: '2026-10-02T00:00:00Z', data: { title: 'A printed paper' } };
  const link = latest.collections[0]!;
  assert.deepEqual(missingFields(link, saved.data), []);
  assert.deepEqual(missingFields(link, paper.data), []);
  const ctx = { today: '2026-10-21', now: '2026-10-21T18:00:00Z', timeZone: 'UTC', weekStart: 0, installedOn: '2026-10-01', records: [saved, paper] };
  assert.equal(createEvaluator(latest, ctx).computed('to_read'), 2);
});

/** The shipped file without what 1.5.0 added: the reading clock and its total. */
function readingList140(latest: PluginManifest): PluginManifest {
  const old = structuredClone(latest) as Mutable;
  old.version = '1.4.0';
  old.collections[0].fields = old.collections[0].fields.filter((f: Mutable) => f.key !== 'time_spent');
  delete old.computed.time_year;
  delete old.habit;
  for (const b of old.views.flatMap((v: Mutable) => v.blocks)) {
    if (b.type === 'stat-row') b.items = b.items.filter((it: Mutable) => it.value !== '$time_year');
  }
  const r = validatePluginData(old);
  if (!r.ok) assert.fail(JSON.stringify(r.issues));
  return r.manifest;
}

test('reading list 1.5.0 adds an optional reading clock: additive, and it needs Apps 0.6', () => {
  const r = parsePluginFile(readFileSync(new URL('./examples/reading-list.yaml', import.meta.url), 'utf8'));
  if (!r.ok) assert.fail(JSON.stringify(r.issues));
  const prev = readingList140(r.manifest);
  const update = checkUpdate(prev, r.manifest);
  assert.equal(update.kind, 'additive');
  assert.deepEqual(update.issues, []);
  assert.equal(update.migrates, false);
  assert.equal(requiredAppsVersion(prev), '0.2');
  assert.equal(requiredAppsVersion(r.manifest), '0.6');

  const link = r.manifest.collections[0]!;
  const old = { title: 'A', status: 'done', done_on: '2026-10-02' };
  assert.deepEqual(missingFields(link, old), []);
  const record = (id: string, data: Record<string, unknown>): PluginRecord => ({ id, collection: 'link', created_at: '2026-10-01T00:00:00Z', data });
  const records = [
    record('a', old),
    record('b', { ...old, time_spent: 45 }),
    record('c', { ...old, done_on: '2025-03-01', time_spent: 100 }),
    record('d', { title: 'B', status: 'to_read', time_spent: 100 }),
  ];
  const ctx = { today: '2026-10-21', now: '2026-10-21T18:00:00Z', timeZone: 'UTC', weekStart: 0, installedOn: '2026-10-01', records };
  assert.equal(createEvaluator(r.manifest, ctx).computed('time_year'), 45);
});

test('reading list 1.4.0 and kanban 1.2.0 are additive and keep their records', () => {
  const ctx = { today: '2026-10-21', now: '2026-10-21T18:00:00Z', timeZone: 'UTC', weekStart: 0, installedOn: '2026-10-01' };
  for (const [name, version, collection, added, appsVersion, data] of [
    ['reading-list', '1.3.0', 'link', ['rating', 'notes'], '0.2', { title: 'A', status: 'done', done_on: '2026-10-02' }],
    ['kanban', '1.1.1', 'card', ['type'], '0.5', { title: 'A', board: 'b', status: 'doing' }],
  ] as const) {
    const r = parsePluginFile(readFileSync(new URL(`./examples/${name}.yaml`, import.meta.url), 'utf8'));
    if (!r.ok) assert.fail(JSON.stringify(r.issues));
    // The previous version: without the new fields, and without the views showing them.
    const latest = name === 'reading-list' ? readingList140(r.manifest) : r.manifest;
    const old = structuredClone(latest) as Mutable;
    old.version = version;
    const c = old.collections.find((x: Mutable) => x.key === collection);
    c.fields = c.fields.filter((f: Mutable) => !(added as readonly string[]).includes(f.key));
    for (const b of old.views.flatMap((v: Mutable) => v.blocks)) {
      if (b.card) delete b.card.subtitle;
      if (b.secondary) b.secondary = b.secondary.filter((k: string) => !(added as readonly string[]).includes(k));
    }
    const prev = validatePluginData(old);
    if (!prev.ok) assert.fail(JSON.stringify(prev.issues));

    const update = checkUpdate(prev.manifest, latest);
    assert.equal(update.kind, 'additive', name);
    assert.deepEqual(update.issues, []);
    assert.equal(requiredAppsVersion(prev.manifest), appsVersion, name);
    assert.equal(requiredAppsVersion(latest), appsVersion, name);

    const spec = latest.collections.find((x) => x.key === collection)!;
    assert.deepEqual(missingFields(spec, data), [], name);
    const saved: PluginRecord = { id: 'a', collection, created_at: '2026-10-01T00:00:00Z', data };
    const [shown] = createEvaluator(latest, { ...ctx, records: [saved] }).records(collection);
    assert.deepEqual(shown?.data, data, name);
    for (const key of added) assert.equal(recordSortValue(spec, saved, key), undefined, `${name}: ${key} has no default`);
  }
});

test('bookmarks needs a url and a title, and starts off Today and out of favorites', () => {
  const r = parsePluginFile(readFileSync(new URL('./examples/bookmarks.yaml', import.meta.url), 'utf8'));
  if (!r.ok) assert.fail(JSON.stringify(r.issues));
  const spec = r.manifest.collections[0]!;
  assert.deepEqual(missingFields(spec, {}).map((f) => f.key), ['url', 'title']);
  assert.equal(initialRecordData(spec).favorite, false);
  assert.equal(r.manifest.today?.default_on, false);
});

// ─── Additive ───────────────────────────────────────────────────────────────

test('wording and new optional things are additive and publishable', () => {
  const r = checkUpdate(
    v1,
    next((m) => {
      m.version = '1.1.0';
      m.description = 'Your reading, organized.';
      book(m).fields.push({ key: 'reread', type: 'boolean', optional: true });
      fieldOf(m, 'status').options.push('abandoned');
      fieldOf(m, 'title').label = 'Book title';
    }),
  );
  assert.equal(r.kind, 'additive');
  assert.deepEqual(r.issues, []);
  assert.ok(r.changes.some((c) => c.message === 'new options for "status": abandoned'));
});

test('a new field with a default is additive: old records read the default', () => {
  const r = checkUpdate(v1, next((m) => {
    m.version = '1.1.0';
    book(m).fields.push({ key: 'format', type: 'select', options: ['paper', 'ebook'], default: 'paper' });
  }));
  assert.equal(r.kind, 'additive');
  assert.deepEqual(r.issues, []);
});

test('the version must go up', () => {
  const r = checkUpdate(v1, next((m) => (m.description = 'x')));
  assert.match(messages(r.issues), /version must go up from 1\.0\.0/);
});

test('the id can not change', () => {
  const r = checkUpdate(v1, next((m) => {
    m.version = '1.0.1';
    m.id = 'my-books';
  }));
  assert.match(messages(r.issues), /must keep the id/);
});

// ─── Breaking ───────────────────────────────────────────────────────────────

const renameAuthor = (m: Mutable) => {
  fieldOf(m, 'author').key = 'authors';
  board(m).card.subtitle = 'authors';
};

test('renaming a field without a migration needs a major version and a migrate block', () => {
  const r = checkUpdate(v1, next((m) => {
    m.version = '1.1.0';
    renameAuthor(m);
  }));
  assert.equal(r.kind, 'breaking');
  assert.match(messages(r.issues), /new major version: 2\.0\.0/);
  assert.match(messages(r.issues), /migrate block from "1\.x"/);
});

test('a migrate block that covers the rename makes it publishable', () => {
  const r = checkUpdate(v1, next((m) => {
    m.version = '2.0.0';
    renameAuthor(m);
    m.migrate = { from: '1.x', steps: [{ rename_field: { collection: 'book', from: 'author', to: 'authors' } }] };
  }));
  assert.equal(r.kind, 'breaking');
  assert.equal(r.migrates, true);
  assert.deepEqual(r.issues, []);
});

test('a removed option is covered by mapping it to a remaining one', () => {
  const dropWant = (m: Mutable) => {
    m.version = '2.0.0';
    const status = fieldOf(m, 'status');
    status.options = ['reading', 'read'];
    status.default = 'reading';
  };
  const without = checkUpdate(v1, next((m) => {
    dropWant(m);
    m.migrate = { from: '1.x', steps: [{ drop_field: { collection: 'book', field: 'gone' } }] };
  }));
  assert.match(messages(without.issues), /not covered by migrate: option "want"/);

  const withMap = checkUpdate(v1, next((m) => {
    dropWant(m);
    m.migrate = { from: '1.x', steps: [{ map_values: { collection: 'book', field: 'status', map: { want: 'reading' } } }] };
  }));
  assert.deepEqual(withMap.issues, []);
});

test('a removed field is covered by drop_field', () => {
  const r = checkUpdate(v1, next((m) => {
    m.version = '2.0.0';
    dropCover(m);
    m.migrate = { from: '1.x', steps: [{ drop_field: { collection: 'book', field: 'cover' } }] };
  }));
  assert.deepEqual(r.issues, []);
});

test('a renamed collection is covered by rename_collection', () => {
  const renamed = JSON.parse(JSON.stringify(v1).replaceAll('"book"', '"novel"')) as Mutable;
  renamed.version = '2.0.0';
  renamed.migrate = { from: '1.x', steps: [{ rename_collection: { from: 'book', to: 'novel' } }] };
  const r = checkUpdate(v1, next((m) => Object.assign(m, renamed)));
  assert.deepEqual(r.issues, []);
});

test('a type change can not be migrated: it says to add a new field instead', () => {
  const r = checkUpdate(v1, next((m) => {
    m.version = '2.0.0';
    fieldOf(m, 'rating').type = 'number';
    m.migrate = { from: '1.x', steps: [{ rename_field: { collection: 'book', from: 'author', to: 'author' } }] };
  }));
  assert.match(messages(r.issues), /not covered by migrate: field "rating" changed type rating → number.*Add a new field instead/);
});

test('a new required field with no default is breaking', () => {
  const r = checkUpdate(v1, next((m) => {
    m.version = '1.1.0';
    book(m).fields.push({ key: 'isbn', type: 'text' });
  }));
  assert.equal(r.kind, 'breaking');
  assert.match(messages(r.issues), /new field "isbn" is required/);
});

test('migrate steps must match the previous version', () => {
  const r = checkUpdate(v1, next((m) => {
    m.version = '2.0.0';
    renameAuthor(m);
    m.migrate = { from: '1.x', steps: [{ rename_field: { collection: 'book', from: 'writer', to: 'authors' } }] };
  }));
  assert.match(messages(r.issues), /previous version has no field "writer"/);
  assert.match(messages(r.issues), /not covered by migrate: field "author" was removed/);
});

test('a migrate block for another major does not apply', () => {
  const r = checkUpdate(v1, next((m) => {
    m.version = '2.0.0';
    renameAuthor(m);
    m.migrate = { from: '0.x', steps: [{ rename_field: { collection: 'book', from: 'author', to: 'authors' } }] };
  }));
  assert.equal(r.migrates, false);
  assert.match(messages(r.issues), /migrate block from "1\.x"/);
});

// ─── The new version's own migrate block is checked on its own ──────────────

test('migrate steps are checked against the new version', () => {
  const bad = structuredClone(v1) as Mutable;
  bad.version = '2.0.0';
  bad.migrate = {
    from: '1.x',
    steps: [
      { drop_field: { collection: 'book', field: 'cover' } },
      { map_values: { collection: 'book', field: 'status', map: { want: 'wishlist' } } },
      { rename_field: { collection: 'book', from: 'x', to: 'writer' } },
    ],
  };
  const r = validatePluginData(bad);
  assert.equal(r.ok, false);
  const text = r.ok ? '' : messages(r.issues);
  assert.match(text, /"cover" still exists/);
  assert.match(text, /unknown option "wishlist"/);
  assert.match(text, /unknown field in "book" "writer"/);
});

// ─── Applying a migration to records ────────────────────────────────────────

const rec = (id: string, collection: string, data: Record<string, unknown>): PluginRecord => ({
  id,
  collection,
  created_at: '2026-10-01T00:00:00Z',
  data,
});

test('applyMigration replays the steps in order and reports what changed', () => {
  const records = [
    rec('a', 'book', { title: 'A', author: 'Le Guin', status: 'want' }),
    rec('b', 'book', { title: 'B', status: 'read' }),
    rec('c', 'note', { author: 'not a book' }),
  ];
  const { records: out, changedIds } = replay(records, {
    from: '1.x',
    steps: [
      { rename_collection: { from: 'book', to: 'novel' } },
      { rename_field: { collection: 'novel', from: 'author', to: 'authors' } },
      { map_values: { collection: 'novel', field: 'status', map: { want: 'reading' } } },
      { drop_field: { collection: 'novel', field: 'title' } },
    ],
  });
  assert.deepEqual(out[0], rec('a', 'novel', { title: 'A', authors: 'Le Guin', status: 'reading' }));
  assert.deepEqual(out[1], rec('b', 'novel', { title: 'B', status: 'read' }));
  assert.deepEqual(out[2], records[2]);
  assert.deepEqual(changedIds, ['a', 'b']);
  assert.equal(records[0]!.collection, 'book', 'input records are not mutated');
});

test('map_values maps every element of a multiselect and drops duplicates', () => {
  const { records: out } = replay([rec('a', 'book', { moods: ['sad', 'blue', 'happy'] })], {
    from: '1.x',
    steps: [{ map_values: { collection: 'book', field: 'moods', map: { sad: 'down', blue: 'down' } } }],
  });
  assert.deepEqual(out[0]!.data.moods, ['down', 'happy']);
});

test('a rename onto a field that already exists is rejected', () => {
  const r = checkUpdate(v1, next((m) => {
    m.version = '2.0.0';
    dropCover(m);
    m.migrate = { from: '1.x', steps: [{ rename_field: { collection: 'book', from: 'cover', to: 'title' } }] };
  }));
  assert.match(messages(r.issues), /"title" already exists in "book"/);
});

test('an additive update still checks the migration it carries', () => {
  const r = checkUpdate(v1, next((m) => {
    m.version = '2.0.0';
    book(m).fields.push({ key: 'authors', type: 'text', optional: true });
    m.migrate = { from: '1.x', steps: [{ rename_field: { collection: 'book', from: 'author', to: 'authors' } }] };
  }));
  assert.equal(r.kind, 'additive');
  assert.match(messages(r.issues), /moves or drops "author", but this version still declares it/);
});

test('a kind change still lists the field changes next to it', () => {
  const withNotes = next((m) => {
    m.collections.push({ key: 'note', kind: 'item', fields: [{ key: 'text', type: 'text' }, { key: 'mood', type: 'text', optional: true }] });
  });
  const r = checkUpdate(withNotes, next((m) => {
    m.version = '2.0.0';
    m.collections.push({ key: 'note', kind: 'event', fields: [{ key: 'text', type: 'text' }] });
  }));
  const paths = r.changes.map((c) => c.path);
  assert.ok(paths.includes('collections.note.kind'));
  assert.ok(paths.includes('collections.note.fields.mood'));
});

test('map_values only uses the map\'s own keys', () => {
  const { records: out, changedIds } = replay([rec('a', 'book', { status: 'constructor' })], {
    from: '1.x',
    steps: [{ map_values: { collection: 'book', field: 'status', map: { want: 'reading' } } }],
  });
  assert.equal(out[0]!.data.status, 'constructor');
  assert.deepEqual(changedIds, []);
});

test('records that predate a field carry its old default through renames and value maps', () => {
  const withDefault = next((m) => {
    fieldOf(m, 'status').default = 'want';
  });
  const old = [rec('a', 'book', { title: 'A' })];
  const mapped = applyMigration(old, { from: '1.x', steps: [{ map_values: { collection: 'book', field: 'status', map: { want: 'reading' } } }] }, withDefault);
  assert.equal(mapped.records[0]!.data.status, 'reading');
  const renamed = applyMigration(old, { from: '1.x', steps: [{ rename_field: { collection: 'book', from: 'status', to: 'state' } }] }, withDefault);
  assert.equal(renamed.records[0]!.data.state, 'want');
  // A map that leaves the default alone stores nothing.
  const untouched = applyMigration(old, { from: '1.x', steps: [{ map_values: { collection: 'book', field: 'status', map: { read: 'done' } } }] }, withDefault);
  assert.deepEqual(untouched.changedIds, []);
});

test('a daily collection cannot be renamed: its record ids derive from the name', () => {
  const pixels = (() => {
    const r = parsePluginFile(readFileSync(new URL('./examples/year-in-pixels.yaml', import.meta.url), 'utf8'));
    if (!r.ok) assert.fail(JSON.stringify(r.issues));
    return { ...r.manifest, version: '1.0.0' };
  })();
  const m = structuredClone(pixels) as Mutable;
  delete m.migrate;
  m.version = '2.0.0';
  m.collections[0].key = 'mood';
  for (const b of m.views[0].blocks) if (b.collection) b.collection = 'mood';
  for (const c of Object.values(m.computed) as Mutable[]) for (const op of ['count', 'streak']) if (c[op] === 'day_state') c[op] = 'mood';
  m.today.widget.collection = 'mood';
  m.hooks[0].pick.collection = 'mood';
  m.migrate = { from: '1.x', steps: [{ rename_collection: { from: 'day_state', to: 'mood' } }] };
  const r2 = validatePluginData(m);
  if (!r2.ok) assert.fail(JSON.stringify(r2.issues));
  assert.match(messages(checkUpdate(pixels, r2.manifest).issues), /daily collection.*can't be renamed/);
});

test('applying a migration again keeps the values it migrated', () => {
  const prev: PluginManifest = {
    ...v1,
    collections: [{ key: 'book', kind: 'item', fields: [
      { key: 'pages', type: 'number', default: 0 },
      { key: 'mood', type: 'select', options: ['ok', 'good'], default: 'ok' },
      { key: 'spare', type: 'text', default: 'x' },
    ] }],
  };
  const rec = (data: Record<string, unknown>) => ({ id: 'r', collection: 'book', occurred_at: null, day: null, created_at: '', updated_at: '', deleted_at: null, data });
  const run = (data: Record<string, unknown>, steps: Parameters<typeof applyMigration>[1]['steps']) =>
    applyMigration([rec(data)], { from: '1.x', steps }, prev);

  const rename = [{ rename_field: { collection: 'book', from: 'pages', to: 'length' } }];
  const once = run({ pages: 300 }, rename);
  assert.deepEqual(applyMigration(once.records, { from: '1.x', steps: rename }, prev).changedIds, []);
  // Migrated on another device, whose records arrived before the new file.
  assert.deepEqual(run({ length: 120 }, rename).records[0]!.data, { length: 120 });
  // Never written: the default carries over.
  assert.deepEqual(run({}, rename).records[0]!.data, { length: 0 });

  const chain = [...rename, { rename_field: { collection: 'book', from: 'length', to: 'size' } }];
  assert.deepEqual(run({ size: 120 }, chain).records[0]!.data, { size: 120 });

  const mapped = [
    { map_values: { collection: 'book', field: 'mood', map: { ok: 'fine' } } },
    { rename_field: { collection: 'book', from: 'mood', to: 'feeling' } },
  ];
  assert.deepEqual(run({ feeling: 'good' }, mapped).records[0]!.data, { feeling: 'good' });

  // Another type isn't the field's value; a cleared one is.
  assert.deepEqual(run({ length: 'long' }, rename).records[0]!.data, { length: 0 });
  assert.deepEqual(run({ length: null }, rename).records[0]!.data, { length: null });

  // What a dropped field left behind is not the renamed field's value.
  const reuse = [{ drop_field: { collection: 'book', field: 'spare' } }, { rename_field: { collection: 'book', from: 'pages', to: 'spare' } }];
  assert.deepEqual(run({ spare: 'old' }, reuse).records[0]!.data, { spare: 0 });
});
