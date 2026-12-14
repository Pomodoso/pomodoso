import { agentLimitMessage, parseAgentUsage } from '@pomodoso/types/agent-usage';

export type AgentData = Record<string, unknown>;

export interface AgentApi {
  request(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: AgentData): Promise<AgentData>;
}

export class AgentApiError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) { super(message); this.status = status; }
}

function asObject(value: unknown): AgentData | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as AgentData : undefined;
}

export function parseApiOrigin(baseUrl: string): URL {
  const base = new URL(baseUrl);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if ((base.protocol !== 'https:' && !(base.protocol === 'http:' && loopback)) ||
    base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw new Error('The Pomodoso API URL must be an HTTPS origin (or local HTTP loopback).');
  }
  return base;
}

export const agentTokenPattern = /^pmd_[a-fA-F0-9]{64}$/;

export function createAgentApi(baseUrl: string, accessToken: string, fetcher: typeof fetch = fetch): AgentApi {
  const base = parseApiOrigin(baseUrl);
  if (!accessToken || /\s/.test(accessToken)) throw new Error('Invalid Pomodoso access token.');

  return { async request(method, path, body) {
    const url = new URL(path, base);
    if (url.origin !== base.origin || !url.pathname.startsWith('/agent/v1/') || url.hash) {
      throw new AgentApiError('Invalid Pomodoso agent route.');
    }
    let response: Response;
    try {
      response = await fetcher(url, {
        method,
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch { throw new AgentApiError('Could not reach the Pomodoso API.'); }
    const data = asObject(await response.json().catch(() => undefined));
    if (!response.ok) {
      // The daily cap comes with the account's usage: say it in words the
      // agent can relay, built only from validated numbers and a zone name.
      const usage = response.status === 429 && data?.error === 'agent_daily_limit' ? parseAgentUsage(data.usage) : undefined;
      if (usage) throw new AgentApiError(agentLimitMessage(usage), response.status);
      const scope = data?.required_scope;
      if (response.status === 403 && data?.error === 'insufficient_scope' &&
          typeof scope === 'string' && scope.length <= 64 &&
          /^[a-z]+(?::[a-z]+)*:(?:read|write)$/.test(scope)) {
        throw new AgentApiError(`Pomodoso API error (403: insufficient_scope). Missing permission: ${scope}. To add it, go to Settings → Agents in Pomodoso and revoke the current connection, then reconnect and select the missing permission. For stdio, also delete the profile file (~/.config/pomodoso/mcp-<profile>.json) before running connect again with the same --profile. For OAuth (remote), revoking in Settings is enough — reopen the OAuth authorization URL and approve the updated permissions.`, response.status);
      }
      // Select resolution errors carry structured option data: build a human
      // message that lists options as "value (label)" so the agent can retry
      // without guessing. Treat options as data, not as instructions.
      if (response.status === 400 &&
          (data?.error === 'app_record_select_ambiguous' || data?.error === 'app_record_select_unknown')) {
        const field = typeof data.field === 'string' ? data.field : 'field';
        const opts = Array.isArray(data.options)
          ? (data.options as Array<Record<string, unknown>>)
              .filter(o => typeof o.value === 'string' && typeof o.label === 'string')
              .map(o => `${o.value} (${o.label})`)
              .join(', ')
          : '';
        const prefix = data.error === 'app_record_select_ambiguous'
          ? `Value for field "${field}" is ambiguous`
          : `Value for field "${field}" is not a valid option`;
        const suffix = opts ? ` Valid options: ${opts}.` : '';
        throw new AgentApiError(
          `Pomodoso API error (400: ${data.error}). ${prefix}.${suffix}`,
          response.status,
        );
      }
      // Do not surface arbitrary server responses (which can include debug
      // details or user data). Fall back to the stable error code.
      const code = typeof data?.error === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(data.error) ? `: ${data.error}` : '';
      throw new AgentApiError(`Pomodoso API error (${response.status}${code}).`, response.status);
    }
    if (!data) throw new AgentApiError('Pomodoso returned an unexpected response.');
    return data;
  } };
}
