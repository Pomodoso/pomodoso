-- A deleted time entry keeps its ID so an offline client cannot resurrect it.
ALTER TABLE pomodoro_session ADD COLUMN deleted_at TIMESTAMPTZ;

-- A delete can wait for the account lock or a concurrent push. Stamp the
-- tombstone after those waits rather than using the start of the transaction.
CREATE FUNCTION stamp_session_revision() RETURNS trigger AS $$
BEGIN
  IF NEW.deleted_at IS NOT NULL THEN
    NEW.updated_at = clock_timestamp();
  ELSE
    NEW.updated_at = NOW();
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER set_updated_at_pomodoro_session ON pomodoro_session;
CREATE TRIGGER set_updated_at_pomodoro_session
  BEFORE UPDATE ON pomodoro_session
  FOR EACH ROW EXECUTE FUNCTION stamp_session_revision();
