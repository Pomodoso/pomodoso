import { occurrenceStatus, resolveTaskStatus, type OccurrenceRow, type RecurrenceRule, type TaskPlacement, type TaskStatusConfig } from '@pomodoso/types';
import { useRef, useState } from 'react';
import { Alert } from 'react-native';

import type { MovePickerProps } from '@/components/MovePicker';
import type { Toast } from '@/components/UndoToast';
import { isResolvedStatus } from '@/constants/taskStatus';
import type { TaskStatus } from '@/db/schema';

import type { useTasks } from './useTasks';

interface RowTask {
  id: string;
  title: string;
  status: TaskStatus;
  statusId: string | null;
  projectId: string | null;
  isPriority: boolean;
  isToday: boolean;
  recurrenceRule: RecurrenceRule | null;
}

interface Options {
  projects: { id: string; name: string; color: string }[];
  statusConfig: TaskStatusConfig;
  maxPriorities: number;
  requestStatus: (id: string, title: string, status: TaskStatus, statusId: string | null, occurrence?: string) => void;
}

/** What every task row shares: the extra TaskRow props, plus the undo notice
 *  and the "Move…" sheet the screen renders once. */
export function useTaskRows(api: ReturnType<typeof useTasks>, { projects, statusConfig, maxPriorities, requestStatus }: Options) {
  const [toast, setToast] = useState<Toast | null>(null);
  const [moving, setMoving] = useState<RowTask | null>(null);
  const toasts = useRef(0);
  // Undo runs after later renders: it needs the lists as they are by then.
  const latest = useRef(api);
  latest.current = api;

  const placementOf = (t: RowTask): TaskPlacement =>
    t.isPriority ? 'priority' : t.isToday ? 'today' : api.thisWeek.some(w => w.id === t.id) ? 'week' : 'backlog';

  function move(t: RowTask, to: TaskPlacement): void {
    const from = placementOf(t);
    if (from === to) return;
    if (to === 'priority') {
      if (!api.togglePriority(t.id, maxPriorities)) {
        Alert.alert('Priorities are full', `You can have up to ${maxPriorities} priorities. Move one out first, or raise the limit in Settings.`);
      }
    } else if (to === 'today') api.toggleToday(t.id);
    else if (to === 'week') api.toggleThisWeek(t.id);
    else if (from === 'priority') api.togglePriority(t.id, maxPriorities);
    else if (from === 'today') api.toggleToday(t.id);
    else api.toggleThisWeek(t.id);
  }

  function notify(onUndo: () => void): void {
    setToast({ id: ++toasts.current, message: 'Done', onUndo });
  }

  function complete(t: RowTask, occurrence?: string): void {
    if (occurrence) {
      api.setTaskStatus(t.id, 'done', undefined, occurrence);
      notify(() => latest.current.undoOccurrence(t.id, occurrence));
    } else if (isResolvedStatus(t.status)) {
      api.reopenTask(t.id);
      setToast(null);
    } else {
      // Completing can re-sort Today; Undo moves this task back too.
      const before = api.sectionIds(t.id);
      api.setTaskStatus(t.id, 'done');
      const moved = before?.indexOf(t.id) !== api.sectionIds(t.id)?.indexOf(t.id);
      notify(() => {
        // Not moved by completing: it stays where it is now, even if
        // reopening would re-sort it.
        const place = moved ? before : latest.current.sectionIds(t.id);
        latest.current.reopenTask(t.id);
        if (place) latest.current.restoreInSection(t.id, place);
      });
    }
  }

  /** `occurrence` marks a recurring task's row in Today. */
  function rowProps(t: RowTask, occurrence?: { date: string; resolved: OccurrenceRow['resolved'] }) {
    const project = projects.find(p => p.id === t.projectId);
    const status: TaskStatus = occurrence ? occurrenceStatus(t.status, occurrence.resolved) : t.status;
    const option = resolveTaskStatus(status, t.statusId, statusConfig);
    const statusName = option.statusId ? option.label
      : status === 'in_progress' ? 'In progress'
      : status === 'cancelled' ? 'Cancelled' : undefined;
    const base = { projectColor: project?.color, projectName: project?.name, statusName };
    // A series has no status of its own: only its occurrences do.
    if (t.recurrenceRule && !occurrence) return { ...base, statusName: undefined };
    if (occurrence?.resolved) {
      const undo = () => api.undoOccurrence(t.id, occurrence.date);
      return { ...base, onComplete: undo, onUndo: undo };
    }
    const movable = !occurrence && !isResolvedStatus(status);
    return {
      ...base,
      onComplete: () => complete(t, occurrence?.date),
      onStatusLongPress: () => requestStatus(t.id, t.title, status, t.statusId, occurrence?.date),
      onMoveToToday: movable && !t.isToday ? () => move(t, 'today') : undefined,
      onMove: movable ? () => setMoving(t) : undefined,
    };
  }

  const movePickerProps: MovePickerProps = {
    visible: moving !== null,
    taskTitle: moving?.title ?? null,
    current: moving ? placementOf(moving) : null,
    onPick: to => {
      if (moving) move(moving, to);
      setMoving(null);
    },
    onCancel: () => setMoving(null),
  };

  return { rowProps, movePickerProps, toastProps: { toast, onDismiss: () => setToast(null) } };
}
