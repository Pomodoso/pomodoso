// Carrying stored records over a breaking update, by replaying the new
// version's `migrate` steps. Pure: returns new records and which ones
// changed; the client persists those (bumping updated_at, so sync propagates
// them like any edit).
//
// drop_field leaves stored values in place on purpose. The engine ignores
// keys a version doesn't declare, so nothing shows them, but an export still
// has them and a later version can bring the field back.

import type { PluginRecord } from './compute.ts';
import type { MigrateStep, PluginManifest, PluginMigrate } from './manifest.ts';

export interface MigrationResult {
  records: PluginRecord[];
  changedIds: string[];
}

function mapValue(v: unknown, map: Record<string, string>): unknown {
  // Own keys only: an option named "constructor" must not hit Object.prototype.
  const to = (x: string) => (Object.hasOwn(map, x) ? map[x]! : x);
  if (typeof v === 'string') return to(v);
  if (Array.isArray(v)) return [...new Set(v.map((x) => (typeof x === 'string' ? to(x) : x)))];
  return v;
}

/**
 * Replays `migrate` on records of `prev` (the version they were written
 * under). A record that predates a field reads that field's default in
 * `prev`; renames and value maps carry that default along, so an old record
 * keeps meaning what it meant.
 *
 * A default only fills a gap: a record that already holds the value under the
 * name this migration leaves it in (another device migrated it, and it synced
 * before the new file did) keeps it.
 *
 * Limits of what a record can tell apart:
 * - A step that renames onto the name of a field the same migration dropped:
 *   the value there may be the old field's leftover or the migrated one, and
 *   the default is written over it.
 * - Chained value maps (`a → b`, `b → c`) map an already mapped value again.
 * - A rename onto a name an earlier version's migration dropped: the old value
 *   is still stored (`drop_field` keeps it), and if it has the field's type it
 *   is taken for the migrated one, so it stays instead of the default.
 */
export function applyMigration(records: readonly PluginRecord[], migrate: PluginMigrate, prev: PluginManifest): MigrationResult {
  // collection → field → default, kept in step with the renames.
  const defaults = new Map(
    prev.collections.map((c) => [c.key, new Map(c.fields.filter((f) => f.default !== undefined).map((f) => [f.key, f.default as unknown]))]),
  );
  const defaultsAt: Map<string, unknown>[] = [];
  for (const step of migrate.steps) {
    defaultsAt.push(new Map(defaults.get(collectionOf(step)) ?? []));
    if ('rename_collection' in step) {
      const d = defaults.get(step.rename_collection.from);
      defaults.delete(step.rename_collection.from);
      if (d) defaults.set(step.rename_collection.to, d);
    } else if ('rename_field' in step) {
      const d = defaults.get(step.rename_field.collection);
      if (d?.has(step.rename_field.from)) {
        d.set(step.rename_field.to, d.get(step.rename_field.from));
        d.delete(step.rename_field.from);
      }
    } else if ('drop_field' in step) {
      defaults.get(step.drop_field.collection)?.delete(step.drop_field.field);
    }
  }

  const changed = new Set<string>();
  const out = records.map((r) => {
    let rec = r;
    const touch = (next: PluginRecord) => {
      if (JSON.stringify(next) !== JSON.stringify(rec)) {
        rec = next;
        changed.add(r.id);
      }
    };

    migrate.steps.forEach((step, i) => {
      const fallback = defaultsAt[i]!;
      if ('rename_collection' in step) {
        if (rec.collection === step.rename_collection.from) touch({ ...rec, collection: step.rename_collection.to });
      } else if ('rename_field' in step) {
        const { collection, from, to } = step.rename_field;
        if (rec.collection !== collection) return;
        if (Object.hasOwn(rec.data, from)) {
          const { [from]: value, ...rest } = rec.data;
          touch({ ...rec, data: { ...rest, [to]: value } });
        } else if (fallback.has(from) && !holds(rec, migrate.steps, i, to, fallback.get(from))) {
          touch({ ...rec, data: { ...rec.data, [to]: fallback.get(from) } });
        }
      } else if ('map_values' in step) {
        const { collection, field, map } = step.map_values;
        if (rec.collection !== collection) return;
        if (Object.hasOwn(rec.data, field)) {
          touch({ ...rec, data: { ...rec.data, [field]: mapValue(rec.data[field], map) } });
        } else if (fallback.has(field) && !holds(rec, migrate.steps, i, field, fallback.get(field))) {
          // Stored explicitly only when the map changes the default's meaning.
          const before = fallback.get(field);
          const after = mapValue(before, map);
          if (JSON.stringify(after) !== JSON.stringify(before)) touch({ ...rec, data: { ...rec.data, [field]: after } });
        }
      }
    });
    return rec;
  });
  return { records: out, changedIds: [...changed] };
}

/**
 * Whether `rec` already has a value for what step `i` calls `field`, under
 * that name or one a later step renames it to. A name that an earlier step
 * dropped or moved away doesn't count: what's left there is another field's.
 * Neither does a value of another type than the field's default (a cleared
 * one, null, does).
 */
function holds(rec: PluginRecord, steps: readonly MigrateStep[], i: number, field: string, fallback: unknown): boolean {
  // The names the record's collection has had up to step i.
  const before = new Set([rec.collection]);
  for (const step of steps.slice(0, i).reverse()) {
    if ('rename_collection' in step && before.has(step.rename_collection.to)) before.add(step.rename_collection.from);
  }
  const gone = new Set<string>();
  for (const step of steps.slice(0, i)) {
    if ('rename_field' in step && before.has(step.rename_field.collection)) gone.add(step.rename_field.from);
    else if ('drop_field' in step && before.has(step.drop_field.collection)) gone.add(step.drop_field.field);
  }

  let collection = rec.collection;
  let name = field;
  const kind = (v: unknown) => (Array.isArray(v) ? 'array' : typeof v);
  const here = () => !gone.has(name) && Object.hasOwn(rec.data, name) && (rec.data[name] === null || kind(rec.data[name]) === kind(fallback));
  if (here()) return true;
  for (const step of steps.slice(i + 1)) {
    if ('rename_collection' in step) {
      if (step.rename_collection.from === collection) collection = step.rename_collection.to;
    } else if ('rename_field' in step && step.rename_field.collection === collection) {
      const { from, to } = step.rename_field;
      if (from === name) {
        name = to;
        if (here()) return true;
      }
      gone.add(from);
    } else if ('drop_field' in step && step.drop_field.collection === collection) {
      gone.add(step.drop_field.field);
    }
  }
  return false;
}

function collectionOf(step: PluginMigrate['steps'][number]): string {
  if ('rename_collection' in step) return step.rename_collection.from;
  if ('rename_field' in step) return step.rename_field.collection;
  if ('map_values' in step) return step.map_values.collection;
  return step.drop_field.collection;
}
