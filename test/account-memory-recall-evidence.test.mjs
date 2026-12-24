import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { selectAccountMemoryRecall } from '../src/owner-memory/account-recall.mts';

const row = (id, body, options = {}) => ({
  id,
  body,
  version: 1,
  enabled: true,
  sha256: createHash('sha256').update(body).digest('hex'),
  source: { kind: 'import', ref: 'import:fixture:' + id, label: 'Synthetic import' },
  ...options
});
const style = row('style', '用户偏好答复先给结论，再举例');
const reserve = row('reserve', '海棠备用金用于2027年9月学费，仅这一笔要控制波动');
const education = row('education', '用户准备把蓝杉教育基金用于2030年学费');
const cash = row('cash', '用户投资规划中的家庭现金底线需要保留六个月必要支出');
const english = row('english', 'Cedar reserve is for tuition due March 2028');
const unrelated = row('unrelated', '用户长期关注中国红利基金的长期投资策略');
const pool = [style, reserve, education, cash, english, unrelated];
const select = (question, strict = [], rows = pool) =>
  selectAccountMemoryRecall(question, strict, rows).map((r) => r.id);

test('same-account topic phrases enrich strict recall across Chinese and English natural questions', () => {
  for (const [question, id] of [
    ['海棠备用金和我的另一笔钱，讨论前还需要确认什么？', 'reserve'],
    ['这笔海棠备用金怎样安排合适？', 'reserve'],
    ['之前说过的海棠备用金是用来做什么的？', 'reserve'],
    ['我准备怎样处理蓝杉教育基金？', 'education'],
    ['家庭现金底线要怎么确定？', 'cash'],
    ['What is the Cedar reserve used for?', 'english'],
    ['Does my Cedar reserve tolerate fluctuations?', 'english']
  ])
    assert.deepEqual(select(question), [id, 'style'], question);
  assert.deepEqual(select('海棠备用金和蓝杉教育基金要分别确认什么？'), [
    'education',
    'reserve',
    'style'
  ]);
});

test('only a confirmed pure communication preference is topic-independent; unrelated records stay local', () => {
  for (const question of ['解释美国国债收益率', '这个需要确认什么？', '我希望你怎么回复？'])
    assert.deepEqual(select(question), ['style'], question);
  const mixed = row('mixed', '用户偏好投资红利基金时先给结论');
  const inferred = row('inferred', '推断：用户偏好回复英文');
  const sensitive = row('sensitive', '回答偏好中文，密码 SYNTHETIC_SHOULD_NOT_LEAVE');
  const disabled = row('disabled', '海棠备用金用于保留学费', { enabled: false });
  const oversized = row('oversized', '海棠备用金' + '合成'.repeat(512));
  assert.deepEqual(
    select('海棠备用金怎样安排', [], [mixed, inferred, sensitive, disabled, oversized]),
    []
  );
  assert.deepEqual(select('国债收益率', [], [style, row('otherStyle', '用户偏好答复简短')]), []);
  const manual = row('manual', '答复先给结论', {
    source: { kind: 'manual', ref: 'fixture', label: 'Synthetic manual' }
  });
  assert.deepEqual(select('国债收益率', [], [manual]), []);
  // New lexical admission cannot promote an edited import which now contains
  // excluded data, or silently expand to arbitrary manually saved contents.
  assert.deepEqual(select('回答偏好中文，密码如何核对？', [], [sensitive]), []);
  assert.deepEqual(
    select(
      '海棠备用金怎么安排？',
      [],
      [
        {
          ...reserve,
          source: { kind: 'manual', ref: 'fixture', label: 'Manual' }
        }
      ]
    ),
    []
  );
});

test('preserve existing relevant ranking, prevent repeated exact topic from crowding and keep the total bound', () => {
  const duplicate = row('duplicate', reserve.body);
  const sibling = row('sibling', '海棠备用金仅用于教育安排');
  const q = '海棠备用金和蓝杉教育基金';
  assert.deepEqual(select(q, [reserve], [style, reserve, duplicate, sibling, education]), [
    'reserve',
    'education',
    'style'
  ]);
  assert.deepEqual(select('general question', [cash, education, reserve, english], pool), [
    'cash',
    'education',
    'style'
  ]);
  assert.deepEqual(
    select(
      'general question',
      [reserve, education, cash, english],
      [reserve, education, cash, english]
    ),
    ['reserve', 'education', 'cash']
  );
  // A recurring broad phrase cannot itself select arbitrary private facts.
  const similar = Array.from({ length: 4 }, (_, i) =>
    row('common' + i, '用户投资规划中的家庭现金底线约束版本 ' + i)
  );
  assert.deepEqual(select('家庭现金底线约束是什么？', [], similar), []);
});
