import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createKnowledgeIndex,
  queryKnowledge,
  BM25_HEALTH_KNOWLEDGE_VERSION
} from '../src/knowledge/index.mts';
import {
  normalizeDocumentCatalog,
  readCatalogPage,
  sha256,
  validateSource
} from '../src/artifacts/source.mts';

// Synthetic document structure, not PDF parsing, financial advice or model quality.
// The old edition deliberately repeats the footnote verbatim: matching the text
// alone must not replace the required page of the requested edition.
const footnote = '[A] Only new subscriptions qualify; existing holdings excluded.';
const current = Object.freeze([
  'SYNTHETIC current edition | Annual fee | Plan Alpha | 0.30% [A].',
  footnote,
  'SYNTHETIC | Redemption fee | Plan Alpha | 0.05%; all holdings.'
]);
const old = Object.freeze([
  'SYNTHETIC old edition | Annual fee | Plan Alpha | 0.25% [A].',
  footnote
]);
const requestedEdition = 'fee-2027';
const tableGroups = Object.freeze({
  'fee-2027': [[1, 2], [3]],
  'fee-2026': [[1, 2]]
});
const poolLimit = 4;
const finalBytes = 130;
const physical = (page, documentId = requestedEdition) => ({ documentId, page });
const cases = Object.freeze([
  {
    id: 'single-page',
    query: 'redemption fee',
    required: [{ ...physical(3), literal: 'Redemption fee | Plan Alpha | 0.05%; all holdings.' }]
  },
  {
    id: 'cross-page',
    query: 'current annual fee plan alpha',
    required: [
      { ...physical(1), literal: 'Annual fee | Plan Alpha | 0.30% [A].' },
      { ...physical(2), literal: footnote }
    ]
  },
  {
    id: 'rank-sensitive',
    query: 'annual fee new subscriptions',
    required: [
      { ...physical(1), literal: 'Annual fee | Plan Alpha | 0.30% [A].' },
      { ...physical(2), literal: footnote }
    ]
  },
  {
    id: 'missing-footnote',
    query: 'annual fee new subscriptions',
    missing: true,
    required: [
      { ...physical(1), literal: 'Annual fee | Plan Alpha | 0.30% [A].' },
      { ...physical(2), literal: footnote }
    ]
  }
]);
const catalogFor = (missing) =>
  normalizeDocumentCatalog({
    schemaVersion: 'document-catalog@1',
    id: missing ? 'synthetic-fees-incomplete' : 'synthetic-fees-complete',
    documents: [
      {
        id: requestedEdition,
        version: '2027',
        name: 'Synthetic current edition',
        pages: missing ? [current[0], 'SYNTHETIC | page intentionally blank.', current[2]] : current
      },
      { id: 'fee-2026', version: '2026', name: 'Synthetic older edition', pages: old }
    ]
  });
// Index-only synthetic table groups. These are frozen structural boundaries,
// independent of the question or answer labels; one table and its continuation.
// Never return the surrogate catalog's sourceId as an original citation.
function collect(original, query, grouped) {
  const allowedDocuments = original.documents.map((d) => d.id);
  const originals = new Map();
  for (const d of original.documents)
    for (let i = 0; i < d.pages.length; i++) {
      const s = readCatalogPage(original, { documentId: d.id, page: i + 1 });
      originals.set(s.sourceId, Object.freeze(validateSource(s)));
    }
  const groups = new Map();
  const text = (pages) => pages.map((p) => p.text).join('\n');
  const documents = original.documents.map((d) => {
    const units = grouped ? tableGroups[d.id] : d.pages.map((_, i) => [i + 1]);
    assert.deepEqual(
      units.flat(),
      d.pages.map((_, i) => i + 1)
    );
    const id = grouped ? 'group-' + d.id : d.id;
    const version = grouped ? 'synthetic-table-group@1:' + d.version : d.version;
    const pages = units.map((unit, i) => {
      const members = unit.map((page) => originals.get(`${d.id}@${d.version}:p${page}`));
      assert.ok(members.every(Boolean));
      groups.set(`${id}@${version}:p${i + 1}`, members);
      return text(members);
    });
    return { id, version, name: grouped ? 'Index-only synthetic table group' : d.name, pages };
  });
  const indexed = grouped
    ? { schemaVersion: 'document-catalog@1', id: original.id + '-table-groups', documents }
    : original;
  const index = createKnowledgeIndex({
    catalog: indexed,
    allowedDocuments: grouped ? documents.map((d) => d.id) : allowedDocuments,
    version: BM25_HEALTH_KNOWLEDGE_VERSION,
    config: { maxResults: poolLimit, maxSourceBytes: 64000 }
  });
  const result = queryKnowledge(index, { query, limit: poolLimit });
  assert.equal(result.ranking.algorithm, 'bm25');
  assert.equal(result.coverage.limit, poolLimit);
  assert.equal(result.coverage.byteLimited, false);
  assert.equal(result.coverage.encodingLimited, false);
  const units = result.hits.map((hit, i) => {
    const members = groups.get(hit.sourceId);
    assert.ok(members?.length);
    assert.equal(result.sources[i].text, text(members));
    assert.equal(hit.sha256, sha256(text(members)));
    for (const m of members) {
      assert.ok(allowedDocuments.includes(m.documentId));
      assert.deepEqual(m, validateSource(readCatalogPage(original, m)));
    }
    return Object.freeze({ members: Object.freeze(members), score: hit.score, unit: hit.sourceId });
  });
  return Object.freeze(units);
}
const pagesOf = (units) => units.flatMap((u) => u.members);
// Keep original pages intact; use one LF byte between pages. Stop before the
// next full page would exceed the identical downstream readable-text budget.
// This is not the engine's internal 64k admission boundary or an LLM token cap.
function readWithin(units) {
  const pages = [];
  let used = 0;
  for (const p of pagesOf(units)) {
    assert.ok(!pages.some((seen) => seen.sourceId === p.sourceId));
    const next = Buffer.byteLength(p.text) + (pages.length ? 1 : 0);
    if (used + next > finalBytes) break;
    pages.push(p);
    used += next;
  }
  assert.equal(used, Buffer.byteLength(pages.map((p) => p.text).join('\n')));
  assert.ok(used <= finalBytes);
  return { pages, used };
}
// The requested current edition is supplied by the question, not its evidence
// labels. A stable partition uses metadata only and cannot invent candidates.
const reorder = (pool, edition) => [
  ...pool.filter((u) => u.members.every((p) => p.documentId === edition)),
  ...pool.filter((u) => !u.members.every((p) => p.documentId === edition))
];
const poolIdentity = (pool) =>
  sha256(
    JSON.stringify(
      pool
        .map((u) => ({
          unit: u.unit,
          score: u.score,
          pages: u.members.map((p) => [p.sourceId, p.sha256])
        }))
        .sort((a, b) => (a.unit < b.unit ? -1 : a.unit > b.unit ? 1 : 0))
    )
  );
const covers = (pages, required, original) =>
  required.every((r) => {
    const exact = readCatalogPage(original, r);
    return pages.some(
      (p) =>
        p.sourceId === exact.sourceId && p.sha256 === exact.sha256 && p.text.includes(r.literal)
    );
  });
function report(pool, required, original, baseline) {
  const candidatePages = pagesOf(pool);
  const shown = readWithin(pool);
  const baselineIds = new Set(pagesOf(baseline).map((p) => p.sourceId));
  return {
    poolSha256: poolIdentity(pool),
    unitCount: pool.length,
    candidatePageCount: candidatePages.length,
    candidatePages: candidatePages.map((p) => p.sourceId),
    candidateComplete: covers(candidatePages, required, original),
    finalReadPageCount: shown.pages.length,
    finalPages: shown.pages.map((p) => p.sourceId),
    finalComplete: covers(shown.pages, required, original),
    usedBytes: shown.used,
    truncated: shown.pages.length < candidatePages.length,
    extraCandidatePages: candidatePages.filter((p) => !baselineIds.has(p.sourceId)).length,
    extraReadPages: shown.pages.filter((p) => !baselineIds.has(p.sourceId)).length
  };
}
test('synthetic table continuation independently separates candidate recall and ranking under a frozen byte budget', (t) => {
  const summaries = [];
  for (const c of cases) {
    const source = catalogFor(c.missing);
    const byPage = collect(source, c.query, false);
    const byTable = collect(source, c.query, true);
    // Step 2 freezes the exact by-page pool; only the ranking changes.
    const sorted = reorder(byPage, requestedEdition);
    assert.equal(poolIdentity(sorted), poolIdentity(byPage));
    assert.deepEqual(collect(source, c.query, false), byPage);
    assert.deepEqual(collect(source, c.query, true), byTable);
    const p = report(byPage, c.required, source, byPage);
    const g = report(byTable, c.required, source, byPage);
    const r = report(sorted, c.required, source, byPage);
    assert.equal(r.candidateComplete, p.candidateComplete);
    if (c.id === 'single-page') {
      assert.ok(p.finalComplete && g.finalComplete && r.finalComplete);
    } else if (c.id === 'cross-page') {
      assert.ok(!p.candidateComplete && !r.finalComplete);
      assert.ok(g.candidateComplete && g.finalComplete && g.extraReadPages === 1);
    } else if (c.id === 'rank-sensitive') {
      assert.ok(p.candidateComplete && !p.finalComplete && p.truncated);
      assert.ok(r.finalComplete);
    } else {
      // Same text really exists in the old edition, but its identity differs.
      assert.ok(pagesOf(byPage).some((x) => x.documentId === 'fee-2026' && x.text === footnote));
      assert.ok(
        pagesOf(byPage).some((x) => x.documentId === requestedEdition && x.text.includes('0.30%'))
      );
      assert.ok(!p.candidateComplete && !g.candidateComplete && !r.finalComplete);
      assert.ok(!g.finalComplete);
    }
    summaries.push({
      case: c.id,
      query: c.query,
      required: c.required.map((x) => ({
        sourceId: readCatalogPage(source, x).sourceId,
        literal: x.literal
      })),
      byPage: p,
      byTable: g,
      samePoolRerank: r
    });
  }
  t.diagnostic(
    JSON.stringify({
      ranking: 'bm25',
      poolLimit,
      finalReadableUtf8Bytes: finalBytes,
      cases: summaries
    })
  );
});
