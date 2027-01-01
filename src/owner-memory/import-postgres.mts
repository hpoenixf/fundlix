import type { Pool, PoolClient } from 'pg';
import { createOwnerMemoryStore } from './pg.mts';
import type { ImportHost } from './import.mts';
import { createImportReceiptStore } from './import-receipt.mts';

async function receiptsAvailable(client: PoolClient) {
  const { rows } = await client.query(`
    SELECT COALESCE(has_table_privilege(current_user, to_regclass('owner_memory_import_receipts'), 'SELECT') AND
      has_table_privilege(current_user, to_regclass('owner_memory_import_receipts'), 'INSERT') AND
      NOT has_table_privilege(current_user, to_regclass('owner_memory_import_receipts'), 'UPDATE') AND
      NOT has_table_privilege(current_user, to_regclass('owner_memory_import_receipts'), 'DELETE') AND
      NOT has_table_privilege(current_user, to_regclass('owner_memory_import_receipts'), 'TRUNCATE'), false) AS available
  `);
  return rows[0]?.available === true;
}

// The existing Owner store owns every write and revision. Use a local encoder only.
export function postgresMemoryImport({
  pool,
  chooseTool,
  localEmbed,
  dimensions,
  embeddingSpace
}: {
  pool: Pool;
  chooseTool: ImportHost['chooseTool'];
  localEmbed: (body: string, kind: 'document' | 'query') => Promise<unknown>;
  dimensions: number;
  embeddingSpace: string;
}): ImportHost {
  return {
    chooseTool,
    async withStore(workspace, work) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout='3s'");
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
          'owner-import:' + workspace
        ]);
        const store = createOwnerMemoryStore({
          db: client,
          embed: localEmbed,
          dimensions,
          embeddingSpace
        });
        const value = await work({
          list: store.list,
          remove: store.remove,
          async saveReceipt(...args) {
            if (await receiptsAvailable(client))
              await createImportReceiptStore(client).save(...args);
          },
          async create(...args) {
            await client.query('SAVEPOINT import_item');
            try {
              const row = await store.create(...args);
              await client.query('RELEASE SAVEPOINT import_item');
              return row;
            } catch (e) {
              await client.query('ROLLBACK TO SAVEPOINT import_item');
              await client.query('RELEASE SAVEPOINT import_item');
              throw e;
            }
          }
        });
        await client.query('COMMIT');
        return value;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    async readReceipt(workspace, batch) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN READ ONLY');
        const receipt = (await receiptsAvailable(client))
          ? await createImportReceiptStore(client).read(workspace, batch)
          : undefined;
        await client.query('COMMIT');
        return receipt;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }
  };
}
