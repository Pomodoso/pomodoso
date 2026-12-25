// The shape of a plugin file (schema v1).
//
// Every object is strict: an unknown key is an error, never ignored, because
// a typo like `colection` silently dropping a setting is exactly the kind of
// mistake an LLM makes and can't see. Cross-references (does `adds: book`
// name a collection? does `$limit` exist?) are not expressible here and are
// checked afterwards in check.ts.

import { z } from './zod.ts';

import {
  BLOCK_TYPES,
  CALENDAR_PERIODS,
  CALENDAR_SHOWS,
  COLLECTION_KINDS,
  COMPUTED_OPS,
  FIELD_TYPES,
  GROUP_PERIODS,
  HOOK_EVENTS,
  NAMED_RANGES,
  PLUGIN_SCHEMA_VERSION,
  PROGRESS_STYLES,
  RANGE_PATTERN,
  VIEW_LAYOUTS,
  SETTING_TYPES,
  STAT_FORMATS,
  TODAY_WIDGET_TYPES,
} from './catalog.ts';

// ─── Primitives ──────────────────────────────────────────────────────────────

const KEY_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
const REF_PATTERN = /^\$[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)?$/;

const key = z.string().regex(KEY_PATTERN, 'must be lower_snake_case: a-z, 0-9 and _, starting with a letter (max 40)');
const label = z.string().min(1).max(80);
const longText = z.string().max(2000);
const literal = z.union([z.string().max(500), z.number(), z.boolean()]);
const valueMap = z.record(key, literal);
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a hex color like #2D8A7A');

export const refString = z
  .string()
  .regex(REF_PATTERN, 'must be a $reference like $limit (references start with $ and use lower_snake_case)');

// JSON Schema export drops .refine() and .superRefine(), so each refinement
// also declares its constraint through .meta(), which the export keeps.
// json-schema.test.ts checks the two agree.

/** `if`/`then` that applies `then` when `type` is one of `types`. */
const whenType = (types: readonly string[], then: Record<string, unknown>, otherwise?: Record<string, unknown>) => ({
  if: { properties: { type: { enum: types } }, required: ['type'] },
  then,
  ...(otherwise ? { else: otherwise } : {}),
});
const forbids = (k: string) => ({ not: { required: [k] } });

const range = z
  .string()
  .refine((v) => (NAMED_RANGES as readonly string[]).includes(v) || RANGE_PATTERN.test(v), {
    message: `expected one of ${NAMED_RANGES.join(', ')}, or a rolling window like 14d or 12mo`,
  })
  .meta({ anyOf: [{ enum: [...NAMED_RANGES] }, { pattern: RANGE_PATTERN.source }] });

// ─── Where ───────────────────────────────────────────────────────────────────

const comparable = z.union([z.number(), refString]);

const whereCondition = z.union([
  literal,
  z
    .strictObject({
      in: z.array(literal).min(1).optional(),
      not_in: z.array(literal).min(1).optional(),
      exists: z.boolean().optional(),
      lt: comparable.optional(),
      lte: comparable.optional(),
      gt: comparable.optional(),
      gte: comparable.optional(),
    })
    .refine((o) => Object.keys(o).length > 0, { message: 'needs at least one of in, not_in, exists, lt, lte, gt, gte' })
    .meta({ minProperties: 1 }),
]);

export const whereSchema = z.record(key, whereCondition);
export type Where = z.infer<typeof whereSchema>;

// ─── Computed values ─────────────────────────────────────────────────────────
// Exactly one operator key per object. Recursive through `ValueRef`, which is
// how `delta` compares two other values and `streak` reads `$limit`.

export interface CountExpr {
  count: string;
  where?: Where | undefined;
  range?: string | undefined;
  by?: string | undefined;
  group?: (typeof GROUP_PERIODS)[number] | undefined;
}
type AggOp = 'sum' | 'avg' | 'min' | 'max';
export type AggExpr = {
  [K in AggOp]: { [P in K]: string } & {
    field: string;
    where?: Where | undefined;
    range?: string | undefined;
    by?: string | undefined;
    group?: (typeof GROUP_PERIODS)[number] | undefined;
  };
}[AggOp];
export type PickExpr =
  | { last: string; where?: Where | undefined; field?: string | undefined }
  | { first: string; where?: Where | undefined; field?: string | undefined };
export interface StreakExpr {
  streak: string;
  where?: Where | undefined;
  at_least?: ValueRef | undefined;
  at_most?: ValueRef | undefined;
}
export interface TaperExpr {
  taper: {
    from: ValueRef;
    down_by?: ValueRef | undefined;
    up_by?: ValueRef | undefined;
    every: (typeof GROUP_PERIODS)[number];
    min?: ValueRef | undefined;
    max?: ValueRef | undefined;
  };
}
export interface DeltaExpr {
  delta: [ValueRef, ValueRef];
}
export interface CalendarExpr {
  calendar: (typeof CALENDAR_PERIODS)[number];
  show?: (typeof CALENDAR_SHOWS)[number] | undefined;
}
export interface RatioExpr {
  ratio: [ValueRef, ValueRef];
}
export type ComputedExpr = CountExpr | AggExpr | PickExpr | StreakExpr | TaperExpr | DeltaExpr | CalendarExpr | RatioExpr;
export type ValueRef = number | string | ComputedExpr;

const group = z.enum(GROUP_PERIODS);

export const valueRefSchema: z.ZodType<ValueRef> = z.lazy(() => z.union([z.number(), refString, computedSchema]));

const aggregate = <K extends AggOp>(op: K) =>
  z.strictObject({
    [op]: key,
    field: key,
    where: whereSchema.optional(),
    range: range.optional(),
    by: key.optional(),
    group: group.optional(),
  } as { [P in K]: typeof key } & {
    field: typeof key;
    where: z.ZodOptional<typeof whereSchema>;
    range: z.ZodOptional<typeof range>;
    by: z.ZodOptional<typeof key>;
    group: z.ZodOptional<typeof group>;
  });

/** Branch order matches COMPUTED_OPS, so an issue's branch index names its operator. */
export const computedSchema: z.ZodType<ComputedExpr> = z.lazy(() =>
  z.union([
    z.strictObject({
      count: key,
      where: whereSchema.optional(),
      range: range.optional(),
      by: key.optional(),
      group: group.optional(),
    }),
    aggregate('sum'),
    aggregate('avg'),
    aggregate('min'),
    aggregate('max'),
    z.strictObject({ last: key, where: whereSchema.optional(), field: key.optional() }),
    z.strictObject({ first: key, where: whereSchema.optional(), field: key.optional() }),
    z.strictObject({
      streak: key,
      where: whereSchema.optional(),
      at_least: valueRefSchema.optional(),
      at_most: valueRefSchema.optional(),
    }),
    z.strictObject({
      taper: z
        .strictObject({
          from: valueRefSchema,
          down_by: valueRefSchema.optional(),
          up_by: valueRefSchema.optional(),
          every: group,
          min: valueRefSchema.optional(),
          max: valueRefSchema.optional(),
        })
        .refine((t) => (t.down_by === undefined) !== (t.up_by === undefined), {
          message: 'needs exactly one of down_by or up_by',
        })
        .meta({ oneOf: [{ required: ['down_by'] }, { required: ['up_by'] }] }),
    }),
    z.strictObject({ delta: z.tuple([valueRefSchema, valueRefSchema]) }),
    z.strictObject({ calendar: z.enum(CALENDAR_PERIODS), show: z.enum(CALENDAR_SHOWS).optional() }),
    z.strictObject({ ratio: z.tuple([valueRefSchema, valueRefSchema]) }),
  ]).meta({ id: 'ComputedValue', description: 'Exactly one operator: count, sum, avg, min, max, last, first, streak, taper, delta, calendar or ratio.' }),
);

// Compile-time guard: the union above must list one branch per operator.
const _opsCovered: Record<(typeof COMPUTED_OPS)[number], true> = {
  count: true, sum: true, avg: true, min: true, max: true, last: true, first: true, streak: true, taper: true, delta: true, calendar: true, ratio: true,
};
void _opsCovered;

// ─── Settings and fields ─────────────────────────────────────────────────────

const selectOption = z.union([
  key,
  z.strictObject({ value: key, label: label.optional(), color: hexColor.optional() }),
]);
export type SelectOption = z.infer<typeof selectOption>;

export const settingSchema = z
  .strictObject({
    key,
    type: z.enum(SETTING_TYPES),
    label,
    default: literal.optional(),
    options: z.array(selectOption).min(1).max(50).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
  })
  .superRefine((s, ctx) => {
    if (s.type === 'select' && !s.options) ctx.addIssue({ code: 'custom', path: ['options'], message: 'a select setting needs options' });
    if (s.type !== 'select' && s.options) ctx.addIssue({ code: 'custom', path: ['options'], message: 'only select settings take options' });
  })
  .meta({ allOf: [whenType(['select'], { required: ['options'] }, forbids('options'))] });
export type PluginSetting = z.infer<typeof settingSchema>;

const OPTION_TYPES = new Set(['select', 'multiselect']);
const RANGED_TYPES = new Set(['number', 'scale', 'rating', 'duration']);

// Use a Unicode pattern so Zod and the directory count code points alike.
const authorDescription = z.string().regex(/^[^\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]{1,240}$/u);

export const fieldSchema = z
  .strictObject({
    key,
    type: z.enum(FIELD_TYPES),
    label: label.optional(),
    description: authorDescription.optional(),
    optional: z.boolean().optional(),
    default: z.union([literal, z.array(z.string())]).optional(),
    options: z.array(selectOption).min(1).max(50).optional(),
    user_editable: z.boolean().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    unit: z.string().max(20).optional(),
    /** A ref field: the collection its records point to. */
    collection: key.optional(),
    where: whereSchema.optional(),
    /** A duration field of an item collection: a ▶/⏸ clock adds to it. */
    timer: z.literal(true).optional(),
  })
  .superRefine((f, ctx) => {
    if (f.type !== 'duration' && f.timer) ctx.addIssue({ code: 'custom', path: ['timer'], message: 'only duration fields take timer' });
    if (f.type === 'ref' && !f.collection) ctx.addIssue({ code: 'custom', path: ['collection'], message: 'a ref field needs the collection it points to' });
    if (f.type !== 'ref' && f.where) ctx.addIssue({ code: 'custom', path: ['where'], message: 'only ref fields take where' });
    if (f.type !== 'ref' && f.collection) ctx.addIssue({ code: 'custom', path: ['collection'], message: 'only ref fields take a collection' });
    if (OPTION_TYPES.has(f.type) && !f.options) ctx.addIssue({ code: 'custom', path: ['options'], message: `a ${f.type} field needs options` });
    if (!OPTION_TYPES.has(f.type) && f.options) ctx.addIssue({ code: 'custom', path: ['options'], message: 'only select and multiselect fields take options' });
    if (f.user_editable && f.type !== 'select') ctx.addIssue({ code: 'custom', path: ['user_editable'], message: 'only select fields can be user_editable' });
    if ((f.min !== undefined || f.max !== undefined) && !RANGED_TYPES.has(f.type)) {
      ctx.addIssue({ code: 'custom', path: ['min'], message: 'min/max only apply to number, scale, rating and duration fields' });
    }
  })
  .meta({
    allOf: [
      whenType([...OPTION_TYPES], { required: ['options'] }, forbids('options')),
      // zod only rejects a true user_editable; false is fine on any field.
      whenType(['select'], {}, { properties: { user_editable: { const: false } } }),
      whenType([...RANGED_TYPES], {}, { allOf: [forbids('min'), forbids('max')] }),
      whenType(['ref'], { required: ['collection'] }, { allOf: [forbids('collection'), forbids('where')] }),
      whenType(['duration'], {}, forbids('timer')),
    ],
  });
export type PluginField = z.infer<typeof fieldSchema>;

export const collectionSchema = z.strictObject({
  key,
  kind: z.enum(COLLECTION_KINDS),
  description: authorDescription.optional(),
  title_field: key.optional(),
  fields: z.array(fieldSchema).min(1).max(50),
});
export type PluginCollection = z.infer<typeof collectionSchema>;

// ─── View blocks ─────────────────────────────────────────────────────────────

const statFormat = z.enum(STAT_FORMATS);
/** bar or ring, or a $setting that picks one (check.ts checks its options). */
const progressStyle = z.union([z.enum(PROGRESS_STYLES), refString]);
const sortField = z.strictObject({ field: key, order: z.enum(['asc', 'desc']).optional() });
/** By a field, or `manual`: the order the user drags the records into. */
const sortSpec = z.union([z.literal('manual'), sortField]);

const blockSchemas = {
  'counter-button': z.strictObject({
    type: z.literal('counter-button'),
    label,
    adds: key,
    details: z.enum(['none', 'form']).optional(),
    set: valueMap.optional(),
    subtract: z.boolean().optional(),
  }),
  'add-button': z.strictObject({ type: z.literal('add-button'), label, adds: key, prefill: valueMap.optional() }),
  form: z.strictObject({ type: z.literal('form'), collection: key }),
  stat: z.strictObject({ type: z.literal('stat'), label, value: valueRefSchema, format: statFormat.optional() }),
  'stat-row': z.strictObject({
    type: z.literal('stat-row'),
    items: z.array(z.strictObject({ label, value: valueRefSchema, format: statFormat.optional() })).min(1).max(4),
  }),
  progress: z.strictObject({
    type: z.literal('progress'),
    label: label.optional(),
    value: valueRefSchema,
    max: valueRefSchema,
    invert: z.boolean().optional(),
    format: statFormat.optional(),
    style: progressStyle.optional(),
  }),
  chart: z.strictObject({
    type: z.literal('chart'),
    label: label.optional(),
    kind: z.enum(['bar', 'line']),
    series: computedSchema,
    reference: valueRefSchema.optional(),
  }),
  list: z.strictObject({
    type: z.literal('list'),
    collection: key,
    filter: whereSchema.optional(),
    primary: key,
    secondary: z.array(key).max(3).optional(),
    open: key.optional(),
    /** A view with `of` this collection: tapping a row opens that record's screen. */
    opens: key.optional(),
    sort: sortSpec.optional(),
    swipe: z.strictObject({ label: label.optional(), set: valueMap }).optional(),
  }),
  'tag-filter': z.strictObject({ type: z.literal('tag-filter'), collection: key, field: key }),
  board: z.strictObject({
    type: z.literal('board'),
    collection: key,
    filter: whereSchema.optional(),
    group_by: key,
    card: z.strictObject({ title: key, subtitle: key.optional(), image: key.optional(), badge: key.optional() }),
    /** The order of the cards in each column; newest first when absent. */
    sort: sortSpec.optional(),
    /** A view with `of` this collection: tapping a card opens it instead of editing it. */
    opens: key.optional(),
  }),
  'year-grid': z.strictObject({
    type: z.literal('year-grid'),
    collection: key,
    color_by: key.optional(),
    legend: z.boolean().optional(),
  }),
  'day-picker': z.strictObject({ type: z.literal('day-picker'), collection: key, field: key }),
  breakdown: z.strictObject({ type: z.literal('breakdown'), collection: key, field: key, range: range.optional() }),
  text: z.strictObject({ type: z.literal('text'), text: longText }),
} satisfies Record<(typeof BLOCK_TYPES)[number], z.ZodType>;

type BlockSchemas = typeof blockSchemas;
export type PluginBlock = { [K in keyof BlockSchemas]: z.infer<BlockSchemas[K]> }[keyof BlockSchemas];

const blockSchemaList = Object.values(blockSchemas) as unknown as [
  BlockSchemas[keyof BlockSchemas],
  ...BlockSchemas[keyof BlockSchemas][],
];
export const blockSchema = z.discriminatedUnion('type', blockSchemaList);

export const viewSchema = z.strictObject({
  id: key,
  label: label.optional(),
  /** The screen of one record of this collection, opened from a list or board (`opens`). */
  of: key.optional(),
  /** `wide`: full width (a browser tab in the extension), for boards. */
  layout: z.enum(VIEW_LAYOUTS).optional(),
  blocks: z.array(blockSchema).min(1).max(30),
});
export type PluginView = z.infer<typeof viewSchema>;

// ─── Today ───────────────────────────────────────────────────────────────────

const widgetSchemas = {
  'mini-counter': z.strictObject({
    type: z.literal('mini-counter'),
    label,
    value: valueRefSchema,
    max: valueRefSchema.optional(),
    adds: key,
    subtract: z.boolean().optional(),
  }),
  'select-today': z.strictObject({
    type: z.literal('select-today'),
    label,
    collection: key,
    field: key,
    /** Once today is set, what the card shows instead of the options. */
    after: z.enum(['year-grid']).optional(),
  }),
  'count-badge': z.strictObject({ type: z.literal('count-badge'), label, value: valueRefSchema }),
  stat: z.strictObject({ type: z.literal('stat'), label, value: valueRefSchema, format: statFormat.optional() }),
  progress: z.strictObject({
    type: z.literal('progress'),
    label,
    value: valueRefSchema,
    max: valueRefSchema.optional(),
    format: statFormat.optional(),
    caption: label.optional(),
    style: progressStyle.optional(),
  }),
  record: z.strictObject({
    type: z.literal('record'),
    label,
    collection: key,
    where: whereSchema.optional(),
    /** The field that names the record (its title). */
    title: key,
    /** A number field edited right on the card. */
    field: key,
    /** A number field of the same record it's measured against (a bar). */
    max: key.optional(),
    caption: label.optional(),
  }),
  list: z.strictObject({
    type: z.literal('list'),
    label,
    collection: key,
    where: whereSchema.optional(),
    /** A view with `of` this collection: tapping a row opens that record's screen. */
    opens: key,
    /** A value per row, read with `$record` as that row (its cards done). */
    badge: valueRefSchema.optional(),
    /** With badge: what it's out of, shown as "badge/badge_of" (done of all its cards). */
    badge_of: valueRefSchema.optional(),
    /** One more row, after the records, opening a view of the app (the cards with no issue). */
    more: z.strictObject({ label, view: key, badge: valueRefSchema.optional() }).optional(),
  }),
  stats: z.strictObject({
    type: z.literal('stats'),
    label,
    items: z.array(z.strictObject({ label, value: valueRefSchema, format: statFormat.optional() })).min(1).max(4),
  }),
} satisfies Record<(typeof TODAY_WIDGET_TYPES)[number], z.ZodType>;

type WidgetSchemas = typeof widgetSchemas;
export type TodayWidget = { [K in keyof WidgetSchemas]: z.infer<WidgetSchemas[K]> }[keyof WidgetSchemas];

const widgetSchemaList = Object.values(widgetSchemas) as unknown as [
  WidgetSchemas[keyof WidgetSchemas],
  ...WidgetSchemas[keyof WidgetSchemas][],
];

export const todaySchema = z.strictObject({
  default_on: z.boolean().optional(),
  widget: z.discriminatedUnion('type', widgetSchemaList),
});

// ─── Hooks and rules ─────────────────────────────────────────────────────────

const actionSchema = z.strictObject({ add: key, set: valueMap.optional() });

const promptHook = z
  .strictObject({
    on: z.enum(['pomodoro_end', 'day_end']),
    ask: label,
    yes: actionSchema.optional(),
    pick: z.strictObject({ collection: key, field: key }).optional(),
  })
  .refine((h) => (h.yes === undefined) !== (h.pick === undefined), { message: 'needs exactly one of yes or pick' })
  .meta({ oneOf: [{ required: ['yes'] }, { required: ['pick'] }] });

const reportHook = z.strictObject({
  on: z.enum(['daily_report', 'weekly_report']),
  line: z.string().min(1).max(300),
});

export const hookSchema = z.union([promptHook, reportHook]);
export type PluginHook = z.infer<typeof hookSchema>;

// Compile-time guard: the two hook shapes cover every event.
const _hooksCovered: Record<(typeof HOOK_EVENTS)[number], true> = {
  pomodoro_end: true, day_end: true, daily_report: true, weekly_report: true,
};
void _hooksCovered;

export const ruleSchema = z.strictObject({
  collection: key,
  when: whereSchema,
  set: valueMap,
  only_if_empty: z.boolean().optional(),
});
export type PluginRule = z.infer<typeof ruleSchema>;

// ─── Habit ───────────────────────────────────────────────────────────────────
// What in the app can count toward one of the user's habits. The file never
// names a habit: the user connects one in the app's settings (habit.ts).

export const habitSchema = z
  .strictObject({
    label,
    /** A `timer: true` field: the seconds its clock runs count. */
    time: z.strictObject({ collection: key, field: key }).optional(),
    /** A record that starts matching `when` counts. */
    done: z.strictObject({ collection: key, when: whereSchema }).optional(),
  })
  .refine((h) => h.time !== undefined || h.done !== undefined, { message: 'needs at least one of time or done' })
  .meta({ anyOf: [{ required: ['time'] }, { required: ['done'] }] });
export type PluginHabit = z.infer<typeof habitSchema>;

// ─── Migrations ──────────────────────────────────────────────────────────────
// How a breaking update carries existing records over. Steps run in order;
// collection names are the NEW ones (after any rename_collection).

export const migrateStepSchema = z.union([
  z.strictObject({ rename_collection: z.strictObject({ from: key, to: key }) }),
  z.strictObject({ rename_field: z.strictObject({ collection: key, from: key, to: key }) }),
  z.strictObject({ map_values: z.strictObject({ collection: key, field: key, map: z.record(key, key) }) }),
  z.strictObject({ drop_field: z.strictObject({ collection: key, field: key }) }),
]);
export type MigrateStep = z.infer<typeof migrateStepSchema>;

export const migrateSchema = z.strictObject({
  /** Major version this migration upgrades from, written `1.x`. */
  from: z.string().regex(/^(0|[1-9]\d*)\.x$/, 'must name the previous major version like 1.x'),
  steps: z.array(migrateStepSchema).min(1).max(30),
});
export type PluginMigrate = z.infer<typeof migrateSchema>;

// ─── The file ────────────────────────────────────────────────────────────────

export const manifestSchema = z.strictObject({
  schema_version: z.literal(PLUGIN_SCHEMA_VERSION),
  id: z.string().regex(/^[a-z][a-z0-9-]{1,49}$/, 'must be lower-kebab-case: a-z, 0-9 and -, starting with a letter (2-50)'),
  name: label,
  version: z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, 'must be a semver version like 1.0.0'),
  icon: z.string().max(40).optional(),
  description: z.string().max(300).optional(),
  author: z.string().max(80).optional(),
  license: z.string().max(40).optional(),
  settings: z.array(settingSchema).max(30).optional(),
  // Empty for an app that keeps no data (a year progress bar).
  collections: z.array(collectionSchema).max(20),
  computed: z.record(key, computedSchema).optional(),
  views: z.array(viewSchema).min(1).max(10),
  today: todaySchema.optional(),
  hooks: z.array(hookSchema).max(10).optional(),
  rules: z.array(ruleSchema).max(20).optional(),
  habit: habitSchema.optional(),
  migrate: migrateSchema.optional(),
});
export type PluginManifest = z.infer<typeof manifestSchema>;
