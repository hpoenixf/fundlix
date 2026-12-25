-- Additive archive support. Apply after postgres-daily-watch.sql as the
-- migration owner, never from the application role. Preserve all occurrences.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, open_etf_runtime;
ALTER TABLE open_etf_runtime.daily_watch
  ADD COLUMN archived_at_ms bigint,
  ADD CONSTRAINT daily_watch_archive_disabled CHECK (
    archived_at_ms IS NULL OR
    (archived_at_ms > 0 AND enabled = 0 AND email_enabled = 0
     AND email_version IS NULL AND email_confirmed_at_ms IS NULL AND digest_version IS NULL)
  );
COMMIT;
