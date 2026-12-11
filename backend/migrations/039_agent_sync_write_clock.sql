-- Agent mutations and device pulls share an account lock. A writer that
-- had to wait for a pull must be stamped after that pull's cursor, not at
-- transaction start. Keep the existing triggers and replace their clocks.
CREATE OR REPLACE FUNCTION stamp_session_revision() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = clock_timestamp();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Apps use a separate server-side pull stamp. Do not change their client
-- updated_at, which is still the revision used for last-write-wins.
CREATE OR REPLACE FUNCTION set_server_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.server_updated_at = clock_timestamp();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
