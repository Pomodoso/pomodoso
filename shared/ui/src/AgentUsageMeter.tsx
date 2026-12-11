import { AGENT_LIMIT_REACHED_TEXT, agentUsageSummary, type AgentUsage } from '@pomodoso/types';

/** Today's agent changes: a bar on capped plans, "Unlimited" otherwise. */
/** `onUpgrade` lets a router navigate in-app; otherwise the link loads `upgradeHref`. */
export function AgentUsageMeter({ usage, upgradeHref, onUpgrade }: {
  usage: AgentUsage;
  upgradeHref?: string | undefined;
  onUpgrade?: (() => void) | undefined;
}) {
  const summary = agentUsageSummary(usage);
  return (
    <div aria-label="Agent changes today" style={{ display: 'grid', gap: 6 }}>
      <div>{summary.label}</div>
      {summary.fraction !== null && (
        <div role="progressbar" aria-valuemin={0} aria-valuemax={usage.limit ?? 0} aria-valuenow={Math.min(usage.used, usage.limit ?? 0)}
          style={{ height: 6, borderRadius: 3, background: 'var(--agent-border, #8b8b8b40)', overflow: 'hidden' }}>
          <div style={{ width: `${summary.fraction * 100}%`, height: '100%',
            background: summary.reached ? 'var(--agent-limit, #ef4444)' : 'var(--agent-usage, #22c55e)' }} />
        </div>
      )}
      {summary.reached && (
        <div role="status">
          {AGENT_LIMIT_REACHED_TEXT}
          {upgradeHref && <> <a href={upgradeHref} {...(/^https?:/.test(upgradeHref) ? { target: '_blank', rel: 'noreferrer' } : {})}
            onClick={onUpgrade && (event => {
              // Keep new-tab clicks native.
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
              event.preventDefault();
              onUpgrade();
            })}>Pro is unlimited.</a></>}
        </div>
      )}
    </div>
  );
}
