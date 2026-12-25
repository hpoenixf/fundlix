-- Separate, additive asset. The existing question remains the exact
-- execution prompt; original_question preserves the owner's reviewed request.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, open_etf_runtime;
ALTER TABLE open_etf_runtime.daily_watch
  ADD COLUMN original_question text,
  ADD CONSTRAINT daily_watch_original_question_bound CHECK
    (original_question IS NULL OR octet_length(original_question) BETWEEN 1 AND 12000);
COMMIT;
