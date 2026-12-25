import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';

test('linked PDF loading does not initialize Project orchestration or a Workspace host', async () => {
  const hooks = registerHooks({
    load(url, context, next) {
      if (url.endsWith('/src/research-project/project.mts') || url.includes('/src/gui-host/'))
        throw new Error('Linked PDF pulled a Project or Workspace host: ' + url);
      return next(url, context);
    }
  });
  try {
    // Make sure the guard is active in this isolated Node test process.
    await assert.rejects(import('../src/research-project/project.mts'), /Linked PDF pulled/);
    const { openLinkedWebPdfOwner } = await import('../src/pdf/linked.mts');
    // Removing an import must not grant a default authority.
    assert.throws(() => openLinkedWebPdfOwner(), /WEB_PDF_SCOPE_DENIED/);
  } finally {
    hooks.deregister();
  }
});

test('retained Owner source readback needs no Workspace GUI module or Project executor', async () => {
  const hooks = registerHooks({
    load(url, context, next) {
      if (url.endsWith('/src/research-project/project.mts') || url.includes('/src/gui-host/'))
        throw new Error('Source readback pulled a Project or Workspace host: ' + url);
      return next(url, context);
    }
  });
  try {
    const { readOwnerWebSources } = await import('../src/conversation/owner-read-sources.mts');
    const run = {
      runId: 'fixture-run',
      rootId: 'fixture-run',
      parentRunId: null,
      snapshot: { phase: 'terminal', messages: [] }
    };
    const args = {
      projectDir: resolve('test-output/retained-sources-without-workspace'),
      definition: {
        runId: run.runId,
        projectId: 'fixture-owner',
        sourceManifestSha256: null,
        config: { ownerConnectivity: { web: true } }
      },
      run,
      publication: {
        receipt: { runId: run.runId, rootId: run.rootId },
        content: { text: 'No retained sources.' }
      }
    };
    assert.deepEqual(await readOwnerWebSources(args), { availability: 'none', readSources: [] });
    assert.deepEqual(
      await readOwnerWebSources({
        ...args,
        publication: { ...args.publication, receipt: { runId: 'other-run', rootId: 'other-run' } }
      }),
      { availability: 'unavailable', readSources: [] }
    );
  } finally {
    hooks.deregister();
  }
});
