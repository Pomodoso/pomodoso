// What to ask an agent connected to Pomodoso, shown on the landing page and
// on /mcp. Each one maps to tools the MCP server really has (get_today,
// task search and edits, time logging, habits, weekly_report, App records,
// start_work/stop_work), so the page never promises what an agent can't do.

export interface McpExample {
  /** What it's for, as a short label. */
  title: string;
  /** What the user types to the agent. */
  ask: string;
  /** What Pomodoso does with it. */
  does: string;
}

export const MCP_EXAMPLES: readonly McpExample[] = [
  {
    title: 'Plan your day',
    ask: 'Show my priorities in Pomodoso and suggest a plan. Don’t move any tasks yet.',
    does: 'Reads today: your priorities, the habits due and your meetings.',
  },
  {
    title: 'Log the work',
    ask: 'Find API-42, log my last nine minutes, and add this handoff note.',
    does: 'Finds the task, logs the time and adds the note.',
  },
  {
    title: 'Track its own work',
    ask: 'Track the time you spend on this refactor under API-42.',
    does: 'Opens a work session on the task and closes it when it’s done.',
  },
  {
    title: 'Keep your habits',
    ask: 'Which habits are still due today? Mark reading as done.',
    does: 'Checks today’s habits and logs the one you did.',
  },
  {
    title: 'Use your apps',
    ask: 'Add “Dune” to my reading list.',
    does: 'Adds a record to one of your Pomodoso apps.',
  },
  {
    title: 'Write the report',
    ask: 'Give me a weekly report. Include my reading app if I granted access.',
    does: 'Focus time, completed tasks and meetings, in your time zone.',
  },
];
