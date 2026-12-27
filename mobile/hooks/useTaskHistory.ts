import { and, eq, isNull } from 'drizzle-orm';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { useMemo, useState } from 'react';

import { db } from '@/db/client';
import type { TaskStatus } from '@/db/schema';
import { pomodoroSession, task } from '@/db/schema';
import { isResolvedStatus } from '@/constants/taskStatus';
import { useSettings } from '@/hooks/useSettings';
import { useTodayDate } from '@/hooks/useTodayDate';
import { useWorkspace } from '@/hooks/useWorkspace';
import { secondsBetween } from '@/utils/time';

// Ports extension's TaskHistoryView (HomeState.tsx) — day-grouped work
// history reached from the Tasks tab. Deliberate simplifications for
// mobile's simpler model: no projects/meetings (don't exist yet), no custom
// date range (just This week / this month, the two extension defaults) —
// these can follow later if actually needed, not built ahead of a real use
// case.

export type HistoryRange = 'week' | 'month';

export interface HistoryTaskRow {
  id: string;
  title: string;
  ticketRef: string | null;
  status: TaskStatus;
  statusId: string | null;
  projectId: string | null;
}

export interface HistoryDay {
  date: string; // YYYY-MM-DD
  label: string;
  totalMinutes: number;
  tasks: HistoryTaskRow[];
}

function todayStr(): string {
  return new Date().toLocaleDateString('en-CA');
}

function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toLocaleDateString('en-CA');
}

// Extension: weekStartDate — most recent occurrence of the configured
// week-start weekday (settings.weekStart, 0=Mon..6=Sun convention).
function mostRecentWeekStart(weekStart: number): string {
  const now = new Date();
  const dow = (now.getDay() + 6) % 7; // JS getDay is 0=Sun..6=Sat; shift to 0=Mon..6=Sun
  const daysSince = (dow - weekStart + 7) % 7;
  return daysAgo(daysSince);
}

function formatDayLabel(dateStr: string): string {
  if (dateStr === todayStr()) return 'Today';
  if (dateStr === daysAgo(1)) return 'Yesterday';
  return new Date(`${dateStr}T00:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

export function useTaskHistory() {
  const [range, setRange] = useState<HistoryRange>('week');
  const { settings } = useSettings();
  // Scoped like the rest of the Tasks tab, and like the extension's history.
  const { scopeId } = useWorkspace();
  const { data: tasks } = useLiveQuery(
    db.select().from(task).where(scopeId === null ? isNull(task.deletedAt) : and(isNull(task.deletedAt), eq(task.workspaceId, scopeId))),
    [scopeId],
  );
  const { data: sessions } = useLiveQuery(db.select().from(pomodoroSession).where(isNull(pomodoroSession.deletedAt)));

  // The day labels say "Today" and "Yesterday", so a new day rebuilds them.
  const today = useTodayDate();
  const allDays = useMemo((): HistoryDay[] => {
    // Only completed/interrupted focus sessions represent real logged time —
    // breaks and never-ended sessions don't belong in a work-history view.
    // Grouped in one pass: asking per task scanned every session each time.
    const logged = new Map<string, NonNullable<typeof sessions>>();
    for (const s of sessions ?? []) {
      if (!s.taskId || s.kind !== 'focus' || !s.endedAt || (s.status !== 'completed' && s.status !== 'interrupted')) continue;
      const list = logged.get(s.taskId);
      if (list) list.push(s);
      else logged.set(s.taskId, [s]);
    }
    const loggedFor = (taskId: string) => logged.get(taskId) ?? [];

    // Same inclusion rule as the extension: a resolved (done/cancelled) task
    // always shows, even with zero logged time; anything else only shows if
    // it actually has logged time (a still-open task you worked on is history
    // too, not just finished ones).
    const historyTasks = (tasks ?? []).filter(t => isResolvedStatus(t.status) || loggedFor(t.id).length > 0);

    const dayGroups = new Map<string, HistoryTaskRow[]>();
    const minutesByTaskAndDay = new Map<string, number>(); // `${taskId}:${date}` -> minutes

    for (const t of historyTasks) {
      const logs = loggedFor(t.id);
      // Bucketed under the day of its MOST RECENT session — matches the
      // extension exactly, including its quirk: if a task was also worked on
      // earlier days, those earlier days' minutes for THIS task don't count
      // toward those earlier days' totals (only toward the bucketed day).
      // Replicated as-is for parity rather than "fixed", since the goal here
      // is matching the extension's actual behavior.
      const effectiveDate =
        logs.length > 0
          ? new Date(logs.reduce((max, s) => (s.startedAt > max ? s.startedAt : max), '')).toLocaleDateString('en-CA')
          : new Date(t.updatedAt).toLocaleDateString('en-CA');

      const minutesOnDay = Math.floor(
        logs
          .filter(s => new Date(s.startedAt).toLocaleDateString('en-CA') === effectiveDate)
          .reduce((sum, s) => sum + secondsBetween(s.startedAt, s.endedAt!), 0) / 60,
      );
      minutesByTaskAndDay.set(`${t.id}:${effectiveDate}`, minutesOnDay);

      const bucket = dayGroups.get(effectiveDate) ?? [];
      bucket.push({ id: t.id, title: t.title, ticketRef: t.ticketRef, status: t.status, statusId: t.statusId, projectId: t.projectId });
      dayGroups.set(effectiveDate, bucket);
    }

    return Array.from(dayGroups.entries())
      .map(([date, dayTasks]) => ({
        date,
        label: formatDayLabel(date),
        totalMinutes: dayTasks.reduce((sum, t) => sum + (minutesByTaskAndDay.get(`${t.id}:${date}`) ?? 0), 0),
        tasks: dayTasks,
      }))
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [tasks, sessions, today]);

  const cutoff = range === 'week' ? mostRecentWeekStart(settings.weekStart) : daysAgo(30);
  const days = allDays.filter(d => d.date >= cutoff);

  const hasAny = allDays.length > 0;
  const hasFiltered = days.length > 0;
  const grandTotalMinutes = days.reduce((sum, d) => sum + d.totalMinutes, 0);

  return { range, setRange, days, allDays, hasAny, hasFiltered, grandTotalMinutes };
}
