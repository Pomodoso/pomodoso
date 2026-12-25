import { asc, eq, isNull } from 'drizzle-orm';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { useRef } from 'react';

import { db } from '@/db/client';
import type { WorkspaceRow } from '@/db/schema';
import { settings, workspace } from '@/db/schema';
import { forgetCalendar } from '@/utils/googleCalendar';
import { uid } from '@/utils/id';
import { triggerSync } from '@/utils/sync';

export interface WorkspaceInput {
  name: string;
  color: string;
}

const ACTIVE_KEY = 'active_workspace_id';

/** Stored in place of an id to mean "show every workspace at once".
 *  Same sentinel the extension keeps in pom_active_ws. */
export const ALL_SENTINEL = 'all';

// db/client.ts's initDb seeds one workspace synchronously at module load,
// unconditionally, before any component can mount — so `workspaces` is
// never empty in practice, and a resolvable "current" workspace always
// exists. Free tier stays capped at this one (entitlements.features.
// multi_workspace gates adding more — see app/workspaces.tsx); addWorkspace
// itself doesn't enforce the cap, same division extension has between
// UI-level gating and the actual mutation. Creating a second workspace
// (Pro, or a dev feature_overrides account) is possible without this being
// pointless: setActiveWorkspace is how app/workspaces.tsx lets a row become
// "current" (Greptile P1 — an earlier version had no way to select a
// created workspace as active at all, so Home and every new task/project/
// session stayed pinned to whichever was oldest forever).
export function useWorkspace(): {
  workspace: WorkspaceRow;
  /** Always a real workspace — what new rows are written to. Never the
   *  sentinel, so every insert satisfies the NOT NULL FK even while the user
   *  is looking at everything at once. */
  workspaceId: string;
  /** What lists filter by: a workspace id, or null for "show everything".
   *  Kept separate from `workspaceId` precisely because reads and writes
   *  want different answers under "All workspaces". */
  scopeId: string | null;
  isAll: boolean;
  workspaces: WorkspaceRow[];
  addWorkspace: (input: WorkspaceInput) => string;
  updateWorkspace: (id: string, input: WorkspaceInput) => void;
  removeWorkspace: (id: string) => void;
  setActiveWorkspace: (id: string) => void;
} {
  const { data: rows } = useLiveQuery(
    db.select().from(workspace).where(isNull(workspace.deletedAt)).orderBy(asc(workspace.createdAt)),
  );
  const { data: activeRows } = useLiveQuery(db.select().from(settings).where(eq(settings.key, ACTIVE_KEY)));

  // Same useLiveQuery-starts-empty gap useSettings.ts documents — a
  // workspaceId is needed to insert a task/session, and code can run before
  // the live query's first async tick resolves (e.g. starting a timer
  // session right after mount).
  const syncFallbackRef = useRef<WorkspaceRow[] | null>(null);
  if (syncFallbackRef.current === null) {
    syncFallbackRef.current = db.select().from(workspace).where(isNull(workspace.deletedAt)).orderBy(asc(workspace.createdAt)).all();
  }
  const activeFallbackRef = useRef<string | undefined>(undefined);
  if (activeFallbackRef.current === undefined) {
    activeFallbackRef.current = db.select().from(settings).where(eq(settings.key, ACTIVE_KEY)).all()[0]?.value;
  }
  const effectiveRows = rows.length > 0 ? rows : syncFallbackRef.current;
  const effectiveActiveRaw = activeRows.length > 0 ? activeRows[0]?.value : activeFallbackRef.current;
  let effectiveActiveId: string | undefined;
  try {
    effectiveActiveId = effectiveActiveRaw ? (JSON.parse(effectiveActiveRaw) as string) : undefined;
  } catch {
    effectiveActiveId = undefined;
  }

  // "All workspaces" is a stored sentinel rather than a real id, matching
  // extension's own 'all' in pom_active_ws. The extension can write it
  // straight onto new rows (its workspaceId is nullable); mobile's is NOT
  // NULL, so the sentinel only ever affects reads and `current` below still
  // resolves to a real workspace for writes to land in.
  const isAll = effectiveActiveId === ALL_SENTINEL;

  // Prefers the persisted active id, but only if it still points at a live
  // workspace — falls back to the oldest live one (the only meaningful
  // choice pre-Fase-B3, and still correct for the common single-workspace
  // case, or if the active one was deleted/never set).
  const current = effectiveRows.find(w => w.id === effectiveActiveId) ?? effectiveRows[0];
  if (!current) {
    // Unlike useSettings.ts (a genuinely absent setting is normal, falls
    // back to a default), there's no meaningful default workspace — and
    // initDb's seed is synchronous and unconditional, so reaching here
    // means that seeding didn't run at all. A real bug worth failing loud
    // on, not one to quietly thread `| null` through every insert call
    // site in the app for a case that can't happen in practice.
    throw new Error('No workspace found — db/client.ts initDb should have seeded one before mount');
  }

  function addWorkspace(input: WorkspaceInput): string {
    const id = uid();
    const now = new Date().toISOString();
    db.insert(workspace).values({ id, name: input.name.trim(), color: input.color, createdAt: now, updatedAt: now }).run();
    triggerSync();
    return id;
  }

  function updateWorkspace(id: string, input: WorkspaceInput): void {
    db.update(workspace)
      .set({ name: input.name.trim(), color: input.color, updatedAt: new Date().toISOString() })
      .where(eq(workspace.id, id))
      .run();
    triggerSync();
  }

  // No cascade to the workspace's own task/project/session rows — matches
  // removeProject's same known, documented gap (useProjects.ts), and in
  // practice unreachable today anyway: the UI (app/workspaces.tsx) disables
  // deleting the last workspace, and multi_workspace is Pro-gated, so a
  // free-tier user can never have a second workspace to delete down to one.
  function removeWorkspace(id: string): void {
    if (effectiveRows.length <= 1) return;
    const now = new Date().toISOString();
    db.update(workspace).set({ deletedAt: now, updatedAt: now }).where(eq(workspace.id, id)).run();
    // Or a later workspace of the same name would inherit the Google account.
    forgetCalendar(id).catch(err => console.warn('[calendar] could not forget the deleted workspace', err));
    triggerSync();
  }

  function setActiveWorkspace(id: string): void {
    const json = JSON.stringify(id);
    db.insert(settings)
      .values({ key: ACTIVE_KEY, value: json })
      .onConflictDoUpdate({ target: settings.key, set: { value: json } })
      .run();
  }

  return {
    workspace: current,
    workspaceId: current.id,
    scopeId: isAll ? null : current.id,
    isAll,
    workspaces: effectiveRows,
    addWorkspace,
    updateWorkspace,
    removeWorkspace,
    setActiveWorkspace,
  };
}
