import { projectArchived, resolveTaskPlacement, type TaskPlacement } from '@pomodoso/types';
import { useState } from 'react';

import { useProjectPicker } from './useProjectPicker';
import { useProjects } from './useProjects';
import { useSettings } from './useSettings';
import { useTasks } from './useTasks';
import { useTodayDate } from './useTodayDate';
import { useWorkspace } from './useWorkspace';

// Everything the "new task" sheet needs, in one place, because two screens
// open it now: Tasks (into the backlog) and Home (into Today).
//
// Extracted rather than copied. The pieces here have to agree with each
// other — which workspace the task is filed into, which projects the picker
// may offer, which workspace a project created from that picker belongs to —
// and the last bug in this area came from exactly that rule living in two
// components and only being applied in one of them.

export function useAddTask({ defaultPlacement = 'backlog' }: { defaultPlacement?: TaskPlacement } = {}) {
  const { tasks, addTask, priorityCount } = useTasks();
  const today = useTodayDate();
  const { settings } = useSettings();
  const { projects, addProject, updateProject, removeProject } = useProjects();
  const { workspaceId, isAll, workspaces } = useWorkspace();

  const [visible, setVisible] = useState(false);
  const [projectId, setProjectId] = useState<string | null>(null);
  // Seeded from the active workspace; under "All" that's the write fallback,
  // which the chips then let the user override before submitting.
  const [targetWorkspaceId, setTargetWorkspaceId] = useState<string>(workspaceId);

  const [placement, setPlacement] = useState<TaskPlacement>(defaultPlacement);
  const [scheduledFor, setScheduledFor] = useState<string | null>(null);
  const prioritiesFull = priorityCount >= settings.maxPriorities;

  const { requestProject, pickerProps } = useProjectPicker(setProjectId);

  // The single definition of "projects available for the task being created",
  // read by both the sheet and the picker it opens.
  const scopedProjects = projects.filter(p => p.workspaceId === targetWorkspaceId);

  // The chips: the projects of the latest tasks first, topped up with the rest.
  // The picked one is always among them, however it was picked.
  const activeIds = scopedProjects.filter(p => !projectArchived(p.endDate, today)).map(p => p.id);
  const usedIds = [...tasks]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(t => t.projectId)
    .filter((id): id is string => !!id && activeIds.includes(id));
  const recentIds = [...new Set([...usedIds, ...activeIds])].slice(0, 3);
  if (projectId && !recentIds.includes(projectId)) recentIds.splice(2, 1, projectId);
  const recentProjects = recentIds.flatMap(id => scopedProjects.filter(p => p.id === id));

  function open(): void {
    // Re-seed on open: the active workspace may have changed since last time.
    setTargetWorkspaceId(workspaceId);
    setPlacement(defaultPlacement);
    setScheduledFor(null);
    setVisible(true);
  }

  function close(): void {
    setVisible(false);
    setProjectId(null);
  }

  return {
    open,
    /** Spread onto <AddTaskModal />. */
    modalProps: {
      visible,
      projects: recentProjects,
      hasProjects: activeIds.length > 0,
      selectedProjectId: projectId,
      onProjectChange: setProjectId,
      // Only under "All workspaces" is there a choice to make; with one
      // active, the task belongs where the user is already looking.
      workspaces: isAll ? workspaces : ([] as typeof workspaces),
      workspaceId: targetWorkspaceId,
      onWorkspaceChange: (id: string) => {
        setTargetWorkspaceId(id);
        // A project belongs to one workspace, so it can't survive the move.
        setProjectId(null);
      },
      placement: resolveTaskPlacement(placement, { status: 'todo', prioritiesFull, scheduledFor }),
      onPlacementChange: (next: TaskPlacement) => {
        setPlacement(next);
        setScheduledFor(null);
      },
      scheduledFor,
      onDateChange: setScheduledFor,
      priorityBlockedReason: prioritiesFull ? `Priorities full (max ${settings.maxPriorities})` : null,
      onRequestProject: () => requestProject(projectId),
      /** Scoped to the same workspace as the sheet. */
      projectPicker: {
        ...pickerProps,
        projects: scopedProjects,
        onCreate: (name: string, color: string): string => addProject(name, color, targetWorkspaceId),
        onUpdate: updateProject,
        onRemove: removeProject,
      },
      onSubmit: (title: string) => {
        addTask(title, projectId, targetWorkspaceId, placement, scheduledFor);
        close();
      },
      onCancel: close,
    },
  };
}
