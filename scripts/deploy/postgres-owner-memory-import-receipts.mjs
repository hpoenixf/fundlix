// Separate additive asset: the existing memory schema and role remain unchanged.
import { ownerMemoryImportReceiptSchema } from '../../src/owner-memory/import-receipt.mts';

export const migration = String.raw`\set ON_ERROR_STOP on
BEGIN;
DO $migration$
BEGIN
  IF (SELECT count(*) FROM open_etf_runtime.schema_version) <> 1 OR
     (SELECT min(version) FROM open_etf_runtime.schema_version) <> 1 OR
     to_regclass('open_etf_runtime.owner_memory_records') IS NULL THEN
    RAISE EXCEPTION 'Owner memory receipt requires existing runtime and memory schema';
  END IF;
END;
$migration$;
SET LOCAL search_path = open_etf_runtime;
${ownerMemoryImportReceiptSchema}
ALTER TABLE owner_memory_import_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE owner_memory_import_receipts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner_scope ON owner_memory_import_receipts;
CREATE POLICY owner_scope ON owner_memory_import_receipts
 USING (workspace_id = open_etf_runtime.scope_key())
 WITH CHECK (workspace_id = open_etf_runtime.scope_key());
REVOKE ALL ON owner_memory_import_receipts FROM PUBLIC;
GRANT SELECT, INSERT ON owner_memory_import_receipts TO :"runtime_role";
COMMIT;
`;
if (import.meta.main) process.stdout.write(migration);
