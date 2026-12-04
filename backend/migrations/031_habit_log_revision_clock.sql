-- An agent can update a habit log after waiting on the account lock. The
-- update must sort after earlier pulls, even if its transaction started first.
CREATE FUNCTION stamp_habit_log_revision() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = GREATEST(clock_timestamp(), OLD.updated_at + interval '1 microsecond');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER set_updated_at_habit_log ON habit_log;
CREATE TRIGGER set_updated_at_habit_log
  BEFORE UPDATE ON habit_log
  FOR EACH ROW EXECUTE FUNCTION stamp_habit_log_revision();
