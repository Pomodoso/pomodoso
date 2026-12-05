// Expose only scopes backed by tools in this release. The API independently
// validates each granted scope before it touches user data.
export const AGENT_SCOPES = [
  ['tasks:read', 'Read tasks, projects and workspaces'], ['tasks:write', 'Create, edit and delete tasks'],
  ['time:write', 'Log focus time and delete time entries'], ['habits:read', 'Read habits and daily progress'],
  ['habits:write', 'Log habit progress'],
  ['reports:read', 'Read focus history (metered reports)'],
  ['reports:summary:read', 'Read daily and weekly task, project and meeting summaries (metered)'],
  ['apps:read', 'View installed Apps and their collection schemas'],
  ['apps:records:read', 'Read data saved in installed App collections'],
] as const;
