-- Task order changes can now come from the agent while it holds the account
-- lock. Use the actual write time, not the transaction start before the lock.
CREATE FUNCTION stamp_task_order_revision() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = GREATEST(clock_timestamp(), OLD.updated_at + interval '1 microsecond');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER set_updated_at_task_order ON task_order;
CREATE TRIGGER set_updated_at_task_order
  BEFORE UPDATE ON task_order
  FOR EACH ROW EXECUTE FUNCTION stamp_task_order_revision();
