-- One current UTC-day counter per account. Multiple agents share it.
CREATE TABLE agent_daily_usage (
    user_id UUID PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
    day DATE NOT NULL,
    used INTEGER NOT NULL CHECK (used > 0)
);
