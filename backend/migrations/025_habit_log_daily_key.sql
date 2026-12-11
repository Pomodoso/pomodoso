-- The wire id is the existing client's habit/date encoding; it preserves
-- only part of the habit UUID and is not unique across distinct habits.
-- Both clients and all upserts identify a log by (habit_id, date). Promote
-- that key without rewriting any existing wire ids.
ALTER TABLE habit_log
    DROP CONSTRAINT habit_log_pkey,
    DROP CONSTRAINT habit_log_habit_id_date_key,
    ADD PRIMARY KEY (habit_id, date);
