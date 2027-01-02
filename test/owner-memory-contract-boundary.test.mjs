import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

test('Owner memory HTTP import and receipt readback do not load PostgreSQL or recall ranking', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
        import assert from 'node:assert/strict';
        import { registerHooks } from 'node:module';
        const [entry, receiptEntry, ...forbidden] = process.argv.slice(1);
        registerHooks({
          load(url, context, nextLoad) {
            assert.ok(!forbidden.includes(url), 'unexpected storage or ranking import: ' + url);
            return nextLoad(url, context);
          }
        });
        const { createOwnerMemoryHandler } = await import(entry);
        const { makeImportReceipt } = await import(receiptEntry);
        const origin = 'https://owner.invalid';
        const batch = '00000000-0000-0000-0000-000000000001';
        const id = '00000000-0000-0000-0000-000000000002';
        const receipt = makeImportReceipt([0], [{index: 0, status: 'saved', id, version: 1}]);
        let reads = 0;
        const store = { list: async () => [] };
        const handler = createOwnerMemoryHandler({
          trustedOrigin: origin,
          resolveSession: () => ({ role: 'owner', workspaceId: 'fixture', temporary: false }),
          store,
          memoryImport: {
            chooseTool: async () => { throw Error('unexpected model/tool selection'); },
            withStore: async () => { throw Error('unexpected write transaction'); },
            readReceipt: async (workspace, requested) => {
              assert.equal(workspace, 'fixture');
              assert.equal(requested, batch);
              reads++;
              return receipt;
            }
          }
        });
        const response = await handler(new Request(origin + '/api/owner/memories/import', {
          method: 'POST', headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'memory_import.receipt', batch, selected: [0] })
        }));
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { batch, state: 'completed', receipt });
        assert.equal(reads, 1);
      `,
      new URL('../src/owner-memory/http.mts', import.meta.url).href,
      new URL('../src/owner-memory/import-receipt.mts', import.meta.url).href,
      new URL('../src/owner-memory/pg.mts', import.meta.url).href,
      new URL('../src/owner-memory/recall-ranking.mts', import.meta.url).href
    ],
    { encoding: 'utf8', timeout: 10000, env: {} }
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
