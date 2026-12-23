import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOwnerFollowupQuestion,
  currentOwnerRequest
} from '../src/conversation/owner-context.mts';
import { catalog } from '../src/data/owner-sources.mjs';
import { projectTaskTime } from '../src/runtime/temporal.mts';
import { freezeOwnerClock, needsOwnerDate } from '../src/research-project/owner-evidence.mts';
import { frozenTaskQuestion } from '../src/research-project/frozen-question.mts';

const instant = '2026-12-23T16:01:00.000Z';
const daily = freezeOwnerClock(undefined, 'Asia/Shanghai', instant);
const q = (question, ownerConnectivity, ownerData, clock = daily) =>
  frozenTaskQuestion(
    { question, config: { ownerConnectivity }, sourceManifestSha256: null, ownerData, ...clock },
    {}
  );

test('the host date is sealed once in the requested zone; old tasks never gain a clock on replay', () => {
  assert.equal(daily.taskTime.taskDate, '2026-12-24');
  assert.equal(freezeOwnerClock(undefined, 'UTC', instant).taskTime.taskDate, '2026-12-23');
  assert.equal(freezeOwnerClock(daily, 'UTC', '2027-01-01T18:00:00.000Z').taskTime, daily.taskTime);
  assert.deepEqual(freezeOwnerClock({}, 'Unknown/Zone'), {});
  assert.throws(() => freezeOwnerClock(undefined, 'Unknown/Zone', instant), {
    code: 'INVALID_TASK_TIME_ZONE'
  });
  const user = { role: 'user', content: '请按2026-12-10查询' };
  const view = projectTaskTime([user], daily.taskTime);
  assert.deepEqual(view[0], user);
  assert.equal(view[1].role, 'system');
  assert.match(view[1].content, /2026-12-24/);
  assert.match(view[1].content, /Do not infer a market session/);
  assert.equal(daily.taskTime.tradingCalendar, undefined);
});

test('only time-sensitive current requests gain an implicit clock, never quoted chat history', () => {
  for (const ask of [
    '看看今天a股的情况',
    '金价下跌的常见原因和近期行情？',
    '明天星期几？',
    'What changed this week?'
  ])
    assert.equal(needsOwnerDate(ask), true);
  const ask = 'Read the public example for a small explanation.';
  const follow = buildOwnerFollowupQuestion(ask, [
    { question: '今天的收盘？', answer: '这不是今天的原始证据。' }
  ]);
  assert.equal(needsOwnerDate(currentOwnerRequest(follow)), false);
  const wire = (at) =>
    q(ask, undefined, undefined, needsOwnerDate(ask) ? freezeOwnerClock(undefined, 'UTC', at) : {});
  assert.equal(wire('2026-12-20T23:59:59.000Z'), wire('2026-12-21T00:00:01.000Z'));
  assert.equal(needsOwnerDate('比较 2026-12-10 和 2026-12-11 的收盘情况'), false);
});

test('current market observations and relative day parts request a clock without matching incidental now', () => {
  for (const ask of [
    '现在A股行情如何？',
    '当前金价是多少？',
    '今早美股表现如何？',
    '昨晚有哪些重要市场公告？',
    "What's the market doing now?",
    'What is the NAV as of now?'
  ])
    assert.equal(needsOwnerDate(ask), true, ask);
  for (const ask of [
    '现在请解释复利的定义。',
    '现在请解释净值是什么。',
    'Now explain compound interest.',
    'Explain how to calculate a price.'
  ])
    assert.equal(needsOwnerDate(ask), false, ask);
  const old = buildOwnerFollowupQuestion('解释净值的定义。', [
    { question: '现在A股行情如何？', answer: '历史内容不代表今天的行情。' }
  ]);
  assert.equal(needsOwnerDate(currentOwnerRequest(old)), false);
  // A previously sealed Run with no clock does not gain one when replayed.
  assert.deepEqual(freezeOwnerClock({}, 'Asia/Shanghai', instant), {});
  const before = q(
    '现在A股行情如何？',
    { web: true, search: 'exa-public-preview' },
    'fundlix-owner-sources@1',
    {}
  );
  const after = q(
    '现在A股行情如何？',
    { web: true, search: 'exa-public-preview' },
    'fundlix-owner-sources@1'
  );
  assert.doesNotMatch(before, /Never ask the owner to supply today/);
  assert.match(after, /Never ask the owner to supply today/);
  assert.match(after, /free public search and read a relevant original/);
  const closed = q('现在A股行情如何？', undefined, undefined);
  assert.match(closed, /Never ask the owner to supply today/);
  assert.doesNotMatch(closed, /public_web_search|query_data/);
});

test('a real fund close catalog is not index evidence: use only the configured public routes', () => {
  const sources = catalog({ wind: 'synthetic', hithink: 'synthetic' });
  const fund = sources.find((s) => s.handle === 'wind-close');
  assert.equal(fund.delivery, 'research');
  assert.equal(fund.basis, 'close-unadjusted');
  assert.equal(sources.find((s) => s.handle === 'hithink-close').delivery, 'owner-only');
  assert.equal(
    sources.some((s) => /上证指数|深证成指|市场宽度/.test(s.title)),
    false
  );
  const data = 'fundlix-owner-sources@1';
  const ask = '看看今天A股的情况';
  const open = q(ask, { web: true, search: 'exa-public-preview', searchAlternates: true }, data);
  assert.match(open, /metadata, not an observation/);
  assert.match(open, /observation date, session and covered venues in the original body/);
  assert.match(open, /earlier close, a midday update or a partial market/);
  assert.match(open, /free public search and read a relevant original/);
  assert.match(open, /not the index, the market or its breadth/);
  assert.match(open, /never send private holdings/);
  assert.match(
    open,
    /Only choose a listed paid search tool when that successful lookup leaves a material evidence gap/
  );
  const paidOnly = q(ask, { web: true, search: 'deepseek-search' }, data);
  assert.doesNotMatch(
    paidOnly,
    /try an authorized free public search|Use public_web_search for public discovery/
  );
  assert.match(paidOnly, /only within its existing authorization and budget/);
  const closed = q(ask, undefined, data);
  assert.match(closed, /No web page access is authorized/);
  assert.match(closed, /No web search is authorized/);
  assert.doesNotMatch(closed, /try an authorized free public search/);
  const readOnly = q(ask, { web: true }, data);
  assert.match(readOnly, /read a known authorized public original/);
  assert.doesNotMatch(readOnly, /try an authorized free public search/);
});

test('explicit dates stay literal, missing tools stay unavailable, and frozen historical questions keep their bytes', () => {
  const ask = '比较 2026-12-10 和 2026-12-11 的收盘情况';
  const today = q(ask, undefined, undefined);
  assert.ok(today.startsWith(ask));
  const historical = {
    question: ask,
    config: { capabilities: ['report', 'task-time'] },
    sourceManifestSha256: null
  };
  assert.equal(
    frozenTaskQuestion({ ...historical, ...daily }, {}),
    frozenTaskQuestion(historical, {})
  );
  assert.match(today, /Honor an explicit requested date/);
  assert.match(today, /Never ask the owner to supply today/);
  assert.match(today, /No external sources/);
  assert.doesNotMatch(today, /public_web_search|query_data/);
  assert.equal(
    q(ask, undefined, undefined, {}),
    ask +
      '\n\nNo external sources, web access, current market prices, or analysis tools were supplied. Answer the question directly where general knowledge suffices. For recent facts or prices that cannot be verified, state that limitation; do not invent citations, quotes or market events.'
  );
});
