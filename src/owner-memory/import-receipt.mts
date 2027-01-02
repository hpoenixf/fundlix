// Final confirmation metadata only. Neither preview text nor saved bodies
// belong in this receipt; saved refers to the original transaction, not the
// current memory version or its enabled/deleted state.
import { createHash } from 'node:crypto';
import { ownerMemoryId } from './contracts.mts';

type Status = 'saved' | 'review' | 'skipped' | 'unsaved';
type ReceiptItem =
  | { index: number; status: 'saved'; id: string; version: 1 }
  | { index: number; status: Exclude<Status, 'saved'> };
export type ImportReceipt = {
  selectionSha256: string;
  items: ReceiptItem[];
};
type QueryPort = {
  query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
};
export const importReceiptTable = 'owner_memory_import_receipts';
export const ownerMemoryImportReceiptSchema = `
CREATE TABLE IF NOT EXISTS owner_memory_import_receipts (
 workspace_id text NOT NULL,
 batch_id uuid NOT NULL,
 selection_sha256 text NOT NULL CHECK (selection_sha256 ~ '^[a-f0-9]{64}$' AND length(selection_sha256)=64),
 items jsonb NOT NULL CHECK (jsonb_typeof(items)='array' AND jsonb_array_length(items) BETWEEN 1 AND 32 AND octet_length(items::text)<=8192),
 PRIMARY KEY (workspace_id,batch_id)
);
`;
function check(value: unknown): asserts value {
  if (!value) throw new TypeError('Invalid memory import receipt');
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function validImportSelection(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 32 &&
    value.length === new Set(value).size &&
    value.every((i) => Number.isInteger(i) && i >= 0 && i < 32)
  );
}
export const importSelectionHash = (selected: number[]) =>
  createHash('sha256').update(JSON.stringify(selected)).digest('hex');

// Verify the persisted shape on both write and cold read, and reconstruct the
// exact permitted fields rather than forwarding a JSONB document verbatim.
export function decodeImportReceipt(value: unknown): ImportReceipt {
  check(
    record(value) &&
      Object.keys(value).sort().join(',') === 'items,selectionSha256' &&
      typeof value.selectionSha256 === 'string' &&
      value.selectionSha256.length === 64 &&
      /^[a-f0-9]{64}$/.test(value.selectionSha256) &&
      Array.isArray(value.items) &&
      value.items.length >= 1 &&
      value.items.length <= 32
  );
  const items: ReceiptItem[] = value.items.map((item: unknown, index: number) => {
    check(record(item) && item.index === index);
    if (item.status === 'saved') {
      check(
        Object.keys(item).sort().join(',') === 'id,index,status,version' &&
          ownerMemoryId(item.id) &&
          item.version === 1
      );
      return { index, status: 'saved', id: item.id, version: 1 };
    }
    check(
      Object.keys(item).sort().join(',') === 'index,status' &&
        (item.status === 'review' || item.status === 'skipped' || item.status === 'unsaved')
    );
    return { index, status: item.status };
  });
  check(
    new Set(items.flatMap((item) => (item.status === 'saved' ? [item.id] : []))).size ===
      items.filter((item) => item.status === 'saved').length
  );
  check(items.some((item) => item.status === 'saved' || item.status === 'unsaved'));
  return { selectionSha256: value.selectionSha256, items };
}
export function makeImportReceipt(
  selected: number[],
  items: readonly { index: number; status: Status; id?: string; version?: number }[]
): ImportReceipt {
  check(validImportSelection(selected));
  const summary = decodeImportReceipt({
    selectionSha256: importSelectionHash(selected),
    items: items.map(({ index, status, id, version }) =>
      status === 'saved' ? { index, status, id, version } : { index, status }
    )
  });
  check(selected.every((i) => i < summary.items.length));
  check(
    summary.items.every(
      (item) =>
        selected.includes(item.index) === (item.status === 'saved' || item.status === 'unsaved')
    )
  );
  return summary;
}
// The host must pass its existing scoped transaction, never an independent
// auto-commit connection for a write. The primary key is append-only: no
// UPDATE or replacement is allowed even after an unknown acknowledgement.
export function createImportReceiptStore(db: QueryPort) {
  function scope(workspace: string, batch: string) {
    check(
      typeof workspace === 'string' &&
        workspace.length > 0 &&
        workspace.length <= 128 &&
        !/[\u0000-\u001f]/.test(workspace) &&
        ownerMemoryId(batch)
    );
  }
  return {
    async save(workspace: string, batch: string, receipt: ImportReceipt) {
      scope(workspace, batch);
      const data = decodeImportReceipt(receipt);
      const { rows } = await db.query(
        'INSERT INTO owner_memory_import_receipts(workspace_id,batch_id,selection_sha256,items) VALUES($1,$2,$3,$4::jsonb) RETURNING batch_id',
        [workspace, batch, data.selectionSha256, JSON.stringify(data.items)]
      );
      check(rows.length === 1 && rows[0].batch_id === batch.toLowerCase());
    },
    async read(workspace: string, batch: string): Promise<ImportReceipt | null> {
      scope(workspace, batch);
      const { rows } = await db.query(
        'SELECT selection_sha256,items FROM owner_memory_import_receipts WHERE workspace_id=$1 AND batch_id=$2',
        [workspace, batch]
      );
      check(rows.length <= 1);
      return rows.length
        ? decodeImportReceipt({
            selectionSha256: rows[0].selection_sha256,
            items: rows[0].items
          })
        : null;
    }
  };
}
