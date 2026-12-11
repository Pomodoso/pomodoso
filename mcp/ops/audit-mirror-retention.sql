-- Read-only retention inventory. No bucket authorizes deletion.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL statement_timeout = '15s';
\ir mirror-retention-query.sql
COMMIT;
