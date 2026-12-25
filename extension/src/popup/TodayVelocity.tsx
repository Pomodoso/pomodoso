import { VELOCITY_MAX_SEGMENTS, todayVelocityLabel, type TodayVelocity as Velocity } from '@pomodoso/types';

// Today's progress above the list. No animation, so nothing to reduce.
export function TodayVelocity({ velocity }: { velocity: Velocity }) {
  const { done, total, percent } = velocity;
  const complete = done === total;
  const label = todayVelocityLabel(velocity);
  const color = complete ? 'var(--color-success)' : 'var(--color-accent)';
  // Done and pending differ by fill against outline, not only by color.
  const segment = (filled: boolean): React.CSSProperties => ({
    flex: 1, height: 6, borderRadius: 3, boxSizing: 'border-box',
    background: filled ? color : 'transparent',
    border: `1px solid ${filled ? color : 'var(--color-border-strong)'}`,
  });
  return (
    <div style={{ margin: '8px 14px 0', padding: '7px 10px 8px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 5 }}>
        <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--color-text-muted)' }}>
          Today's velocity
        </span>
        <span style={{ fontSize: 13, fontWeight: 700, color: complete ? color : 'var(--color-text)', fontVariantNumeric: 'tabular-nums' }}>
          {percent}%
        </span>
        <span style={{ marginLeft: 'auto', fontSize: 11, color: complete ? color : 'var(--color-text-muted)' }}>
          {complete ? '✓ ' : ''}{label}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label="Today's velocity"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`${percent}%, ${label}`}
        style={{ display: 'flex', gap: 3 }}
      >
        {total <= VELOCITY_MAX_SEGMENTS ? (
          Array.from({ length: total }, (_, i) => <span key={i} style={segment(i < done)} />)
        ) : (
          <span style={{ ...segment(false), display: 'flex', overflow: 'hidden' }}>
            <span style={{ width: `${percent}%`, background: color }} />
          </span>
        )}
      </div>
    </div>
  );
}
