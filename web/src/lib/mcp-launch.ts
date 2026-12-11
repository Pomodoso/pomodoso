import { FREE_ENTITLEMENTS } from '@pomodoso/types';

// Marketing is a release switch, separate from the staging pairing UI and
// from the backend entitlement checks that actually authorize access.
export const MCP_LAUNCHED = import.meta.env.VITE_MCP_LAUNCHED === 'true';
// The local Chrome timer bridge ships separately (extension build flags).
export const MCP_TIMER_LAUNCHED = MCP_LAUNCHED && import.meta.env.VITE_MCP_TIMER_LAUNCHED === 'true';
export const MCP_FREE_LIMIT = FREE_ENTITLEMENTS.features.agent_uses_per_day;
export const MCP_FREE_FEATURE = `Pomodoso MCP: ${MCP_FREE_LIMIT} changes a day (reading is unlimited)`;
export const MCP_PRO_FEATURE = 'Pomodoso MCP: unlimited changes';
export const MCP_REMOTE_URL = 'https://mcp.pomodoso.com/mcp';
