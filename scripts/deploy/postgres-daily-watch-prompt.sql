-- Separate, additive asset. The existing question remains the exact
-- execution prompt; original_question preserves the owner's reviewed request.
-- Its revision must move with question_revision in the same transaction.
-- An older writer can still edit ordinary watches, but cannot silently change
-- a compiled prompt while retaining a stale, apparently reviewed original.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, open_etf_runtime;
ALTER TABLE open_etf_runtime.daily_watch
  ADD COLUMN original_question text,
  ADD COLUMN original_question_revision integer,
  ADD CONSTRAINT daily_watch_original_question_bound CHECK (
    (original_question IS NULL AND original_question_revision IS NULL)
    OR (original_question IS NOT NULL AND original_question_revision IS NOT NULL
      AND original_question_revision = question_revision
      AND octet_length(original_question) BETWEEN 1 AND 12000)
  );
COMMIT;
