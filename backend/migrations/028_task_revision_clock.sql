-- Task revisions double as incremental pull timestamps. The account lock or
-- row lock can be acquired long after the transaction started; NOW() would
-- otherwise stamp the edit with a time from before that wait.
CREATE FUNCTION stamp_task_revision() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = GREATEST(clock_timestamp(), OLD.updated_at + interval '1 microsecond');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER set_updated_at_task ON task;
CREATE TRIGGER set_updated_at_task
  BEFORE UPDATE ON task
  FOR EACH ROW EXECUTE FUNCTION stamp_task_revision();
