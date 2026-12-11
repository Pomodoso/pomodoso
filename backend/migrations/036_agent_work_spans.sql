-- Server bookkeeping only. In-progress agent rows are intentionally absent
-- from device pull; completed spans sync as ordinary stopwatch entries.
ALTER TABLE pomodoro_session ADD COLUMN work_agent_id uuid;
ALTER TABLE pomodoro_session ADD COLUMN work_heartbeat_at timestamptz;
ALTER TABLE pomodoro_session ADD CONSTRAINT pomodoro_work_span_shape CHECK (
    (work_agent_id IS NULL AND work_heartbeat_at IS NULL) OR
    (work_agent_id IS NOT NULL AND work_heartbeat_at IS NOT NULL AND mode = 'stopwatch' AND kind = 'focus')
);
CREATE UNIQUE INDEX pomodoro_open_agent_work ON pomodoro_session (work_agent_id)
    WHERE work_agent_id IS NOT NULL AND status = 'active' AND deleted_at IS NULL;
CREATE INDEX pomodoro_expiring_agent_work ON pomodoro_session (work_heartbeat_at)
    WHERE work_agent_id IS NOT NULL AND status = 'active' AND deleted_at IS NULL;
