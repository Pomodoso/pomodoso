// Plugins: declarative YAML mini-apps. Kept out of the package's main entry
// (`@pomodoso/types/plugins`) so importing a plain type never pulls in the
// YAML parser or zod.

export * from './catalog.ts';
export { createEvaluator, type EvalContext, type PluginEvaluator, type PluginRecord, type PluginValue, type SeriesPoint } from './compute.ts';
export { checkManifest, optionValue } from './check.ts';
export { checkUpdate, compareVersions, diffManifests, type ChangeKind, type ManifestChange, type UpdateReport } from './diff.ts';
export { PLUGIN_JSON_SCHEMA_URL, pluginJsonSchema } from './json-schema.ts';
export { PUBLISH_DRAFT_PARAM, decodePublishDraft, encodePublishDraft, manifestToYaml } from './publish-draft.ts';
export { PLUGIN_EXPORT_VERSION, parsePluginExport, serializePluginExport, type PluginExport, type PluginExportResult } from './export.ts';
export { APP_HABIT_COUNTED_KEY, HABIT_LINK_KEY, countedRecords, habitDoneTransition, habitFits, habitLinkId, habitTakesProgress, withoutHabitLink, type LinkHabit } from './habit.ts';
export { habitDeclarationChanged, settingsAfterManifestChange } from './habit-link.ts';
export { PLUGIN_DAILY_NAMESPACE, dailyRecordId, uuidV5 } from './ids.ts';
export { didYouMean, formatPath, type PluginIssue } from './issues.ts';
export * from './manifest.ts';
export { applyMigration, type MigrationResult } from './migrate.ts';
export { applyOnceSynced, CATCH_UP_TIMEOUT_MS, describeStep, disconnectsHabit, isAutomaticUpdate, planPluginUpdate, updateFor, type AvailableUpdate, type PluginUpdatePlan, type SyncedUpdateIO, type SyncedUpdateOutcome } from './update.ts';
export { parsePluginFile, validatePluginData, type PluginParseResult } from './parse.ts';
export { prepareRecordData, resolveSelectInputs, type OptionRef, type PreparedRecordData, type RecordLink, type ResolveSelectResult, type SelectError } from './record-write.ts';
export { addDays, localDayOf } from './dates.ts';
export { DAY_END_DAYS, EMPTY_PROMPT_STATE, PROMPT_ARM_MS, breakKey, earlierDayQuestion, hookId, localNoon, pendingDayEnd, pickBreakPrompt, promptDay, promptHooks, type PendingDayEnd, type PromptCandidate, type PromptHook, type PromptState } from './prompts.ts';
export { APP_TIMER_MAX_SECONDS, appClockLabel, appTimerData, appTimerSeconds, timerFields } from './timer.ts';
export { APP_TIMER_KEY, APP_TIMER_SAVED_KEY, type AppTimerState } from './timer-state.ts';
export { iso, planDuplicateMerge, pluginFromSync, pluginRecordFromSync, pluginRecordSyncData, pluginSyncData, rowsFromExport, toEngineRecord, type PluginRecordRow, type PluginRow } from './rows.ts';
export { applyRules, cascadeIds, dropSlot, recordTitle, recordFormState, refChoices, matchingChoices, type FieldChoice, type FieldChoices, fieldLabel, fieldOptions, formatMinutes, formatStat, humanize, initialRecordData, missingFields, normalizeOption, optionsSettingKey, positionChanges, recordPosition, reportLines, showsOnToday, sortByPosition, sortRecords, recordSortValue, sortTodayApps, todayListSort, templateFormat, todayOrderChanges, POSITION_KEY, SHOW_ON_TODAY_KEY, TODAY_ORDER_KEY, type PluginOption, type RecordSort } from './view.ts';
export { STARTER_PROMPT, TOP_LEVEL_DOCS, llmsFullTxt, llmsTxt, remixPrompt } from './llms.ts';
export { BLOCK_DOCS, COLLECTION_DOCS, COMPUTED_DOCS, FIELD_DOCS, FORMAT_DOCS, HOOK_DOCS, WIDGET_DOCS } from './docs.ts';
export { GUIDE_BLOCK_EXAMPLES, GUIDE_COMPUTED_EXAMPLES, GUIDE_FIRST_APP, GUIDE_HABIT_EXAMPLE, GUIDE_HOOK_EXAMPLES, GUIDE_PLAYGROUND, GUIDE_WIDGET_EXAMPLES, guideManifestData, guideSeedRecords } from './guide.ts';
export { APPS_VERSION, APPS_VERSION_CLIENTS, BASE_APPS_VERSION, compareAppsVersions, requiredAppsVersion, worksWith } from './apps-version.ts';
