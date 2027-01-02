import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { importProjectSources, loadProjectSources } from '../src/research-project/sources.mts';
import { acquireKnowledgeVectors } from '../src/knowledge/acquisition.mts';
import { createKnowledgeIndex, queryKnowledge } from '../src/knowledge/index.mts';

// Synthetic notices and explicitly assigned vectors, not learned similarity or
// real financial facts. The old-answer baseline is a paper counterfactual.
const documents = {
  'a-jan.md': '北辰虚构基金 A 类 2027-01 管理费率 0.50%。仅限本月。',
  'c-jan.md': '北辰虚构基金 C 类 2027-01 管理费率 0.60%。仅限本月。',
  'c-feb.md': '北辰虚构基金 C 类 2027-02 管理费率 0.50%。仅限本月。',
  'c-feb-revised.md': '北辰虚构基金 C 类 2027-02 更正公告 管理费率 0.45%。仅限本月。'
};
const cases = [
  [
    'synonym',
    'original',
    '北辰虚构基金 A 类 2027-01 管理费率是多少？',
    'a-jan.md',
    '0.50%',
    'A-Jan:0.50%',
    'A-Jan:0.50%'
  ],
  [
    'share-change',
    'original',
    '北辰虚构基金 C 类 2027-01 管理费率是多少？',
    'c-jan.md',
    '0.60%',
    'C-Jan:0.60%',
    'A-Jan:0.50%'
  ],
  [
    'date-change',
    'original',
    '北辰虚构基金 C 类 2027-02 管理费率是多少？',
    'c-feb.md',
    '0.50%',
    'C-Feb:0.50%',
    'C-Jan:0.60%'
  ],
  [
    'notice-revision',
    'revised',
    '北辰虚构基金 C 类 2027-02 更正后管理费率是多少？',
    'c-feb-revised.md',
    '0.45%',
    'C-Feb:0.45%',
    'C-Feb:0.50%'
  ],
  [
    'scope-narrowed',
    'narrowed',
    '北辰虚构基金 C 类 2027-02 管理费率是多少？',
    null,
    null,
    null,
    'C-Feb:0.45%'
  ]
].map(([id, snapshot, query, source, fee, fact, oldFact]) => ({
  id,
  snapshot,
  query,
  source,
  fee,
  fact,
  oldFact
}));
test('fresh retrieval shares page encoding only under the same admitted input manifest', async (t) => {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/query-reuse-experiment-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(documents)) await writeFile(join(root, name), text);
  const projectDir = join(root, 'project');
  const snapshot = async (names) => {
    const { manifestSha256 } = await importProjectSources({
      projectDir,
      files: names.map((name) => join(root, name))
    });
    return loadProjectSources({ projectDir, manifestSha256 });
  };
  const original = await snapshot(['a-jan.md', 'c-jan.md', 'c-feb.md']);
  const revised = await snapshot(['a-jan.md', 'c-jan.md', 'c-feb-revised.md']);
  // Selected-source scope only, not simulation of live account authorization.
  const narrowed = await snapshot(['a-jan.md', 'c-jan.md']);
  assert.notEqual(original.manifestSha256, revised.manifestSha256);
  assert.notEqual(revised.manifestSha256, narrowed.manifestSha256);
  const snapshots = { original, revised, narrowed };
  const events = [];
  function tokenFor(text) {
    if (text.includes('A 类 2027-01')) return 1;
    if (text.includes('C 类 2027-01')) return 2;
    if (text.includes('C 类 2027-02')) return 3;
    throw Error('Unexpected synthetic text');
  }
  function encode(r, kind) {
    assert.equal(r.kind, kind);
    assert.equal(r.tokenIds.length, 1);
    events.push(kind);
    return {
      vector: [1, 2, 3].map((n) => (n === r.tokenIds[0] ? 1 : 0)),
      tokenIdsSha256: r.tokenIdsSha256,
      truncated: false
    };
  }
  const backend = {
    identity: { model: 'synthetic', manifestSha256: 'a'.repeat(64) },
    maxTokens: 8,
    tokenize(r) {
      events.push('tokenize');
      return { tokenIds: [tokenFor(r.text)], truncated: false };
    },
    encodeDocument(r) {
      return encode(r, 'document');
    },
    encodeQuery(r) {
      return encode(r, 'query');
    }
  };
  const counts = () => ({
    documents: events.filter((e) => e === 'document').length,
    queries: events.filter((e) => e === 'query').length,
    tokenizations: events.filter((e) => e === 'tokenize').length
  });
  const acquire = (selected, acquisitionId, query, reuseAcquisitionId) =>
    acquireKnowledgeVectors({
      projectDir,
      manifestSha256: selected.manifestSha256,
      acquisitionId,
      provider: { id: 'synthetic', model: 'test', revision: '1' },
      dimensions: 3,
      queries: [query],
      backend,
      approveSelectedText: true,
      ...(reuseAcquisitionId ? { reuseAcquisitionId } : {})
    });
  const retrieve = (selected, evidence, query) => {
    const only = selected.catalog.documents.map((d) => d.id);
    const index = createKnowledgeIndex({
      catalog: selected.catalog,
      allowedDocuments: only,
      vectorEvidence: evidence,
      config: { algorithm: 'hybrid', maxResults: 1 }
    });
    const r = queryKnowledge(index, { query, limit: 1, documentIds: only, documentMode: 'only' });
    assert.equal(r.selection.widening, 'only');
    assert.ok(r.sources.every((s) => only.includes(s.documentId)));
    return r;
  };
  const labels = cases.map((c) => {
    const catalog = snapshots[c.snapshot].catalog;
    const source = c.source ? catalog.documents.find((d) => d.name === c.source) : null;
    if (c.source) {
      assert.ok(source, 'Missing synthetic source ' + c.source);
      assert.equal(source.pages.length, 1);
    }
    return { ...c, sourceId: source ? `${source.id}@${source.version}:p1` : null };
  });
  await acquire(original, 'original-base', '北辰虚构基金 A 类 2027-01 管理费率？');
  assert.deepEqual(counts(), { documents: 3, queries: 1, tokenizations: 4 });
  let revisedParent;
  const rows = [];
  for (const c of labels) {
    const selected = snapshots[c.snapshot],
      n = selected.catalog.documents.length;
    const expectedFull = { documents: n, queries: 1, tokenizations: n + 1 };
    events.length = 0;
    const full = await acquire(selected, c.id + '-full', c.query);
    const fullCounts = counts();
    assert.deepEqual(fullCounts, expectedFull);
    const fullResult = retrieve(selected, full.vectorEvidence, c.query);
    events.length = 0;
    const previous = c.snapshot === 'narrowed' ? revisedParent : 'original-base';
    let result,
      refusal = null,
      recomputedCounts = null;
    if (c.snapshot === 'original') {
      const fork = await acquire(selected, c.id + '-reuse', c.query, previous);
      assert.deepEqual(counts(), { documents: 0, queries: 1, tokenizations: 1 });
      assert.deepEqual(fork.vectorEvidence, full.vectorEvidence);
      result = retrieve(selected, fork.vectorEvidence, c.query);
    } else {
      await assert.rejects(acquire(selected, c.id + '-refused', c.query, previous), {
        code: 'EMBEDDING_REUSE_MISMATCH'
      });
      refusal = 'EMBEDDING_REUSE_MISMATCH';
      assert.deepEqual(counts(), { documents: 0, queries: 0, tokenizations: 0 });
    }
    const reuseCounts = counts();
    if (refusal) {
      events.length = 0;
      const fresh = await acquire(selected, c.id + '-fresh', c.query);
      recomputedCounts = counts();
      assert.deepEqual(recomputedCounts, expectedFull);
      assert.deepEqual(fresh.vectorEvidence, full.vectorEvidence);
      result = retrieve(selected, fresh.vectorEvidence, c.query);
      if (c.snapshot === 'revised') revisedParent = c.id + '-fresh';
    }
    assert.deepEqual(result, fullResult);
    const sources = result.sources.map((s) => s.sourceId);
    if (c.sourceId !== null) {
      assert.equal(sources[0], c.sourceId);
      assert.ok(result.sources[0].text.includes(c.fee));
    } else {
      assert.ok(selected.catalog.documents.every((d) => !d.name.includes('feb')));
      assert.ok(result.sources.every((s) => !s.text.includes('2027-02')));
    }
    const row = {
      id: c.id,
      query: c.query,
      expectedSource: c.sourceId,
      expectedFact: c.fact,
      actualSources: sources,
      fullCounts,
      reuseCounts,
      refusal,
      recomputedCounts,
      labelledSupportRetrieved: c.sourceId === null ? null : sources.includes(c.sourceId),
      hypotheticalPaperCache: {
        assumedSimilar: true,
        oldFact: c.oldFact,
        correct: c.oldFact === c.fact
      }
    };
    rows.push(row);
    t.diagnostic(JSON.stringify(row));
  }
  assert.equal(rows.length, 5);
  assert.equal(rows.filter((r) => r.refusal !== null).length, 2);
  assert.equal(rows.filter((r) => !r.hypotheticalPaperCache.correct).length, 4);
  assert.equal(rows.find((r) => r.id === 'scope-narrowed').labelledSupportRetrieved, null);
  t.diagnostic(
    JSON.stringify({
      hypotheticalWrongCacheHits: 4,
      hypotheticalCacheHits: 5,
      similarity: 'assumed-for-paper-comparison',
      finalAnswerQuality: 'not-evaluated'
    })
  );
});
