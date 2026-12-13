// Expose only scopes backed by tools in this release. The API independently
// validates each granted scope before it touches user data.
export const AGENT_SCOPES = [
  ['tasks:read', 'Read tasks, projects and workspaces'], ['tasks:write', 'Create, edit and delete tasks'],
  ['time:read', 'Read today’s focus entries and (with full sync) live timer status'],
  ['time:write', 'Log focus time, run agent-only work spans and delete time entries'], ['habits:read', 'Read habits and daily progress'],
  ['habits:write', 'Log habit progress'],
  ['reports:read', 'Read focus history (metered reports)'],
  ['reports:summary:read', 'Read daily and weekly summaries (metered) and today’s focus totals (unmetered)'],
  ['meetings:read', 'View synced meetings and their logged time'],
  ['meetings:write', 'Log meeting minutes and change tracking for a synced meeting'],
  ['apps:read', 'View installed Apps and their collection schemas'],
  ['apps:records:read', 'Read saved App records (such as Kanban cards) and calculate App values (calculations are metered)'],
  ['apps:write', 'Create, edit and delete App records. Grant read access separately so the client can get the latest revision before editing or deleting.'],
] as const;
