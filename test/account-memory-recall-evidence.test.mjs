import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { selectImportedCommunicationPreference } from '../src/owner-memory/account.mts';
import { OWNER_MEMORY_LIST_LIMIT } from '../src/owner-memory/pg.mts';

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
const cn = row('cn', '用户长期关注蓝杉指数基金');
const en = row('en', 'The user plans to invest in the Cedar reserve for tuition');
const otherStyle = row('other', '用户偏好答复简短');
const select = (question, rows) => selectImportedCommunicationPreference(question, rows)?.id;

test('one confirmed third-person communication import can answer only the existing explicit preference intent', () => {
  for (const question of ['我偏好什么？', '我喜欢哪些', 'What do I prefer?'])
    assert.equal(select(question, [reserve, cn, en, style]), 'style');
  assert.equal(select('我偏好什么？', [reserve, cn, en]), undefined);
  assert.equal(select('我偏好什么？', [style, otherStyle]), undefined);
});

test('no generalized lexical or blanket style admission for unrelated Chinese and English queries', () => {
  const rows = [
    style,
    reserve,
    cn,
    en,
    row('wild', 'The user plans to set up their reserve for tuition'),
    row('fee', '用户的学费将在2027年9月到期'),
    row('career', '我的工作年限比较长，计划2029年转行')
  ];
  for (const question of [
    '用户长期关注的天气信息在哪里查？',
    'The user plans to bake a cake, what ingredients are needed?',
    '我的工作年限比较长时如何选择一种运动？',
    'What animals live in their reserve?',
    '用户的学费计算公式是什么？',
    '海棠备用金和我的另一笔钱，讨论前还需要确认什么？',
    '解释美国国债收益率',
    '我买了什么？',
    '我偏好什么？顺便查天气'
  ])
    assert.equal(select(question, rows), undefined, question);
});

test('disabled, manual, edited mixed-topic, unclear or sensitive records cannot become a fallback', () => {
  const query = '我偏好什么？';
  for (const candidate of [
    row('disabled', style.body, { enabled: false }),
    row('manual', style.body, {
      source: { kind: 'manual', ref: 'fixture', label: 'Synthetic manual' }
    }),
    row('mixed', '用户偏好投资红利基金时先给结论'),
    row('inferred', '推断：用户偏好回复英文'),
    row('sensitive', '回答偏好中文，密码 SYNTHETIC_SHOULD_NOT_LEAVE'),
    row('oversized', '答复先给结论' + '合成'.repeat(512))
  ])
    assert.equal(select(query, [candidate]), undefined, candidate.id);
});

test('a full bounded management list cannot prove preference uniqueness beyond pagination', () => {
  const query = '我偏好什么？';
  const filler = Array.from({ length: OWNER_MEMORY_LIST_LIMIT - 1 }, (_, i) =>
    row('unrelated' + i, '合成的非导入记录 ' + i, {
      enabled: false,
      source: { kind: 'manual', ref: 'fixture', label: 'Synthetic manual' }
    })
  );
  // The original store returns the latest full page and cannot prove whether
  // a conflicting preference lies just outside it. Even disabled non-import
  // entries consume that list bound, so do not filter them before this guard.
  assert.equal(select(query, [style, ...filler.slice(0, -1)]), 'style');
  assert.equal(select(query, [style, ...filler]), undefined);
  assert.equal(select(query, [style, ...filler, otherStyle]), undefined);
});
