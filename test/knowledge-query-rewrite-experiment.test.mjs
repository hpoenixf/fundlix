import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from '../src/artifacts/source.mts';
import { createKnowledgeIndex, queryKnowledge } from '../src/knowledge/index.mts';

// Run: node --test test/knowledge-query-rewrite-experiment.test.mjs
// Fixed fictional fund notices. Lexical retrieval only: not automatic model
// query rewriting, answer quality, or real fund disclosure.
const documents = [
  {
    id: 'beichen-a-jan',
    name: '北辰示例基金 A 类旧公告',
    version: '1',
    pages: ['北辰示例基金 A 类 2027 年 1 月生效 管理费率 0.50%。仅限 2027 年 1 月。']
  },
  {
    id: 'beichen-a-feb',
    name: '北辰示例基金 A 类新公告',
    version: '2',
    pages: ['北辰示例基金 A 类 2027 年 2 月生效 管理费率 0.40%。仅限 2027 年 2 月。']
  },
  {
    id: 'beichen-c-jan',
    name: '北辰示例基金 C 类旧公告',
    version: '1',
    pages: ['北辰示例基金 C 类 2027 年 1 月生效 管理费率 0.60%。仅限 2027 年 1 月。']
  },
  {
    id: 'beichen-c-feb',
    name: '北辰示例基金 C 类新公告',
    version: '2',
    pages: ['北辰示例基金 C 类 2027 年 2 月生效 管理费率 0.50%。仅限 2027 年 2 月。']
  },
  {
    id: 'nanxing-a-jan',
    name: '南星示例基金 A 类公告',
    version: '1',
    pages: ['南星示例基金 A 类 2027 年 1 月 管理费率 0.20%。']
  },
  {
    id: 'nanxing-c-feb',
    name: '南星示例基金 C 类公告',
    version: '2',
    pages: ['南星示例基金 C 类 2027 年 2 月 管理费率 0.30%。']
  },
  {
    id: 'scope-excluded',
    name: '另一个亦获准但非本次范围的虚构公告',
    version: '1',
    pages: ['outscopeonlymarker 北辰示例基金 C 类 2027 年 3 月 管理费率 0.10%。']
  },
  {
    id: 'unadmitted',
    name: '不可读取的合成资料',
    version: '1',
    pages: ['unadmittedonlymarker 北辰示例基金 C 类 2027 年 3 月 管理费率 0.90%。']
  }
];
const catalog = {
  schemaVersion: 'document-catalog@1',
  id: 'fee-query-rewrite-synthetic',
  documents
};
const only = documents.slice(0, 6).map((d) => d.id);
const allowedDocuments = documents.slice(0, 7).map((d) => d.id);
const k = 1;

// Freeze labels for the original questions, rather than relabeling queries after rewriting.
const cases = [
  {
    id: 'q1-ellipsis-subject',
    context: '本题基金为北辰示例基金。',
    question: 'A 类 2027 年 1 月管理费率？',
    expected: {
      fund: '北辰示例基金',
      share: 'A 类',
      date: '2027 年 1 月',
      sourceIds: ['beichen-a-jan@1:p1'],
      answerability: 'direct-answer'
    },
    queries: {
      original: 'A 类 2027 年 1 月管理费率？',
      completed: '北辰示例基金 A 类 2027 年 1 月 管理费率？',
      lossy: '北辰示例基金 2027 年 1 月 管理费率？'
    }
  },
  {
    id: 'q2-switch-share',
    context: '先前问北辰示例基金 A 类 2027 年 1 月；现在明确切换 C 类和下个月。',
    question: '那 C 类下个月呢？',
    expected: {
      fund: '北辰示例基金',
      share: 'C 类',
      date: '2027 年 2 月',
      sourceIds: ['beichen-c-feb@2:p1'],
      answerability: 'direct-answer'
    },
    queries: {
      original: '那 C 类下个月呢？',
      completed: '北辰示例基金 C 类 2027 年 2 月 管理费率？',
      lossy: '北辰示例基金 2027 年 2 月 管理费率？'
    }
  },
  {
    id: 'q3-switch-date',
    context: '先前问北辰示例基金 C 类 2027 年 2 月；现在改问 1 月。',
    question: '北辰示例基金 C 类 1 月呢？',
    expected: {
      fund: '北辰示例基金',
      share: 'C 类',
      date: '2027 年 1 月',
      sourceIds: ['beichen-c-jan@1:p1'],
      answerability: 'direct-answer'
    },
    queries: {
      original: '北辰示例基金 C 类 1 月呢？',
      completed: '北辰示例基金 C 类 2027 年 1 月 管理费率？',
      lossy: '北辰示例基金 C 类 管理费率？'
    }
  },
  {
    id: 'q4-not-disclosed-in-scope',
    context:
      '固定检索范围中只有北辰示例基金 C 类 1、2 月公告，没有 3 月公告。日期是询问的生效月，不把旧公告当新月证据。',
    question: '北辰示例基金 C 类 3 月呢？',
    expected: {
      fund: '北辰示例基金',
      share: 'C 类',
      date: '2027 年 3 月',
      sourceIds: [],
      answerability: 'insufficient'
    },
    queries: {
      original: '北辰示例基金 C 类 3 月呢？',
      completed: '北辰示例基金 C 类 2027 年 3 月 管理费率？',
      lossy: '北辰示例基金 C 类 管理费率？'
    }
  }
];

const index = createKnowledgeIndex({
  catalog,
  allowedDocuments,
  config: { algorithm: 'bm25', maxResults: k }
});

test('human query variants measure fixed original-question support with one scoped BM25 call per arm', (t) => {
  const rankings = [
    ['beichen-a-jan@1:p1', 'beichen-a-jan@1:p1', 'beichen-a-jan@1:p1'],
    ['nanxing-c-feb@2:p1', 'beichen-c-feb@2:p1', 'beichen-a-feb@2:p1'],
    ['beichen-c-jan@1:p1', 'beichen-c-jan@1:p1', 'beichen-c-feb@2:p1'],
    ['beichen-c-feb@2:p1', 'beichen-c-feb@2:p1', 'beichen-c-feb@2:p1']
  ];
  const rows = [];
  let queryCount = 0;
  assert.equal(index.version, 'admitted-bm25-pages@2');
  assert.deepEqual([...index.allowedDocuments].sort(), [...allowedDocuments].sort());
  for (const [caseIndex, c] of cases.entries()) {
    assert.equal(c.queries.original, c.question);
    for (const [armIndex, [arm, query]] of Object.entries(c.queries).entries()) {
      queryCount++;
      const result = queryKnowledge(index, {
        query,
        limit: k,
        documentIds: only,
        documentMode: 'only'
      });
      const sourceIds = result.sources.map((s) => s.sourceId);
      assert.equal(result.querySha256, sha256(query));
      assert.deepEqual(result.selection.requested, only);
      assert.equal(result.selection.mode, 'only');
      assert.equal(result.selection.widening, 'only');
      assert.equal(result.coverage.documents, only.length);
      assert.equal(result.coverage.completeWithinCollection, false);
      assert.equal(sourceIds.length, k);
      assert.ok(result.sources.every((s) => only.includes(s.documentId)));
      assert.deepEqual(sourceIds, [rankings[caseIndex][armIndex]]);
      const literalConstraints = Object.fromEntries(
        Object.entries({
          fund: c.expected.fund,
          share: c.expected.share,
          date: c.expected.date
        }).map(([key, value]) => [key, query.includes(value)])
      );
      const row = {
        id: c.id,
        context: c.context,
        originalQuestion: c.question,
        arm,
        actualQuery: query,
        expected: c.expected,
        literalConstraints,
        sourceIds,
        status: result.status,
        candidateReturned: sourceIds.length > 0,
        labelledSupportRetrieved:
          c.expected.answerability === 'insufficient'
            ? null
            : c.expected.sourceIds.every((id) => sourceIds.includes(id))
      };
      rows.push(row);
      t.diagnostic(JSON.stringify(row));
    }
  }
  assert.equal(queryCount, 12);
  const summary = Object.fromEntries(
    ['original', 'completed', 'lossy'].map((arm) => {
      const selected = rows.filter((r) => r.arm === arm);
      const answerable = selected.filter((r) => r.expected.answerability === 'direct-answer');
      return [
        arm,
        {
          supported: answerable.filter((r) => r.labelledSupportRetrieved === true).length,
          answerable: answerable.length,
          insufficientCandidates: selected.filter(
            (r) => r.expected.answerability === 'insufficient' && r.candidateReturned
          ).length
        }
      ];
    })
  );
  assert.deepEqual(summary, {
    original: { supported: 2, answerable: 3, insufficientCandidates: 1 },
    completed: { supported: 3, answerable: 3, insufficientCandidates: 1 },
    lossy: { supported: 1, answerable: 3, insufficientCandidates: 1 }
  });
  assert.ok(
    rows
      .filter((r) => r.arm === 'completed')
      .every((r) => Object.values(r.literalConstraints).every(Boolean))
  );
  // A lucky hit after deleting the share label does not establish constraint preservation.
  const lucky = rows.find((r) => r.id === 'q1-ellipsis-subject' && r.arm === 'lossy');
  assert.equal(lucky.literalConstraints.share, false);
  assert.equal(lucky.labelledSupportRetrieved, true);
  assert.ok(
    rows
      .filter((r) => r.expected.answerability === 'insufficient')
      .every((r) => r.labelledSupportRetrieved === null)
  );
  t.diagnostic(
    JSON.stringify({
      indexSha256: index.indexSha256,
      k,
      queryCount,
      summary,
      finalAnswerQuality: 'not-evaluated'
    })
  );
});

test('empty only scope never falls back to a granted excluded or unadmitted document', () => {
  // Separate scope controls, not extra queries in any arm.
  for (const query of ['outscopeonlymarker', 'unadmittedonlymarker']) {
    const result = queryKnowledge(index, {
      query,
      limit: k,
      documentIds: only,
      documentMode: 'only'
    });
    assert.equal(result.status, 'no-evidence');
    assert.deepEqual(result.sources, []);
    assert.equal(result.selection.widening, 'only');
    assert.equal(result.coverage.documents, only.length);
  }
});
