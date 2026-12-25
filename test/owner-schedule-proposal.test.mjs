import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OWNER_SCHEDULE_TOOL,
  ownerSchedulePreview,
  ownerScheduleProposalTool,
  readOwnerScheduleProposal
} from '../src/schedule/owner-proposal.mts';
import { projectTurnTools } from '../src/runtime/turn-tools.mts';
import { parseScheduleWallTime } from '../src/schedule/wall-time.mts';
import { compileSchedulePrompt } from '../src/schedule/compile-prompt.mts';
import { planResearchToolMenu } from '../src/tools/research-tool-menu.mts';

const anchor = Date.parse('2027-01-02T16:00:00+08:00');
const question = '最近 12 小时发生的跟美股有关的消息，重点看纳斯达克';
const daily = { kind: 'daily', localTime: '09:00', question };
const identity = { projectId: 'fixture', conversationId: 'conversation', messageId: 'message' };

test('strict preview preserves execution-relative window and validates clocks, future date and only known missing fields', () => {
  assert.deepEqual(ownerSchedulePreview(daily, anchor), {
    kind: 'draft',
    localTime: '09:00',
    question
  });
  assert.deepEqual(
    ownerSchedulePreview(
      { kind: 'once', localDate: '2027-01-03', localTime: '09:00', question },
      anchor
    ),
    { kind: 'draft', onceOn: '2027-01-03', localTime: '09:00', question }
  );
  for (const bad of [
    { ...daily, localTime: '九点前' },
    { ...daily, localTime: '25:00' },
    { ...daily, emailEnabled: true },
    { ...daily, question: '' },
    { kind: 'once', localDate: '2027-02-30', localTime: '09:00', question },
    { kind: 'once', localDate: '2027-01-02', localTime: '09:00', question },
    { kind: 'clarification', missing: 'mail' },
    { kind: 'weekly', localTime: '09:00', question }
  ])
    assert.equal(ownerSchedulePreview(bad, anchor), null, JSON.stringify(bad));
  assert.deepEqual(ownerSchedulePreview({ ...daily, timeZone: 'America/New_York' }, anchor), {
    kind: 'clarification',
    missing: 'time-zone'
  });
  assert.deepEqual(
    ownerSchedulePreview({ ...daily, timeZone: 'Asia/Shanghai' }, anchor),
    ownerSchedulePreview(daily, anchor)
  );
  assert.deepEqual(
    ownerSchedulePreview(
      {
        kind: 'once',
        localDate: '2027-01-03',
        localTime: '09:00',
        question,
        timeZone: 'Europe/London'
      },
      anchor
    ),
    {
      kind: 'clarification',
      missing: 'time-zone'
    }
  );
  assert.deepEqual(ownerSchedulePreview({ kind: 'clarification', missing: 'time' }, anchor), {
    kind: 'clarification',
    missing: 'time'
  });
});

test('only a single actual first-round paired Host receipt produces a reviewable draft, stable across cold read', async () => {
  const call = { id: 'schedule-call', name: OWNER_SCHEDULE_TOOL, arguments: daily };
  let first = true;
  const tool = ownerScheduleProposalTool({ anchor, first: (id) => first && id === call.id });
  assert.match(tool.description, /Decide from meaning in any language/);
  const value = await tool.execute(daily, { callId: call.id });
  await tool.verifyResult(value, { call });
  const snapshot = {
    status: 'completed',
    phase: 'terminal',
    rounds: 2,
    answer: JSON.stringify({
      schemaVersion: 'owner-schedule-compiled@1',
      objective: '汇总美股信息',
      focus: '纳斯达克',
      timeWindow: '每次执行前12小时',
      sources: '交易所、监管机构和发行人原文',
      report: '日期、事件和原文链接',
      evidence: '无可核实证据时明确说明'
    }),
    messages: [
      { role: 'user', content: '创建定时任务，每天早上 九点告诉我' + question },
      { role: 'assistant', calls: [call] },
      {
        role: 'tool',
        callId: call.id,
        result: { callId: call.id, status: 'succeeded', dispatched: true, value }
      }
    ]
  };
  const card = readOwnerScheduleProposal(snapshot, anchor, identity, 'completed');
  assert.deepEqual(card, {
    question,
    localTime: '09:00',
    kind: 'draft',
    requestId: card.requestId,
    compilation: 'compiled',
    compiledPrompt: compileSchedulePrompt(snapshot.answer)
  });
  assert.match(card.requestId, /^w[a-f0-9]{24}$/);
  assert.deepEqual(
    readOwnerScheduleProposal(structuredClone(snapshot), anchor, identity, 'completed'),
    card
  );
  assert.notEqual(
    readOwnerScheduleProposal(snapshot, anchor, { ...identity, messageId: 'other' }, 'completed')
      .requestId,
    card.requestId
  );
  assert.match(card.compiledPrompt, /每次执行前12小时/);
  assert.equal(
    readOwnerScheduleProposal(
      { ...snapshot, status: 'failed', phase: 'result-consumed', rounds: 1, answer: '' },
      anchor,
      identity,
      'active'
    ).compilation,
    'pending'
  );
  assert.equal(
    readOwnerScheduleProposal(
      { ...snapshot, status: 'failed', phase: 'terminal', rounds: 1, answer: '' },
      anchor,
      identity,
      'failed'
    ).compilation,
    'unconfirmed'
  );
  assert.equal(
    readOwnerScheduleProposal(snapshot, anchor, identity, 'active').compilation,
    'pending'
  );
  assert.equal(
    readOwnerScheduleProposal({ ...snapshot, answer: 'invalid' }, anchor, identity, 'completed')
      .compilation,
    'unconfirmed'
  );
  assert.equal(
    readOwnerScheduleProposal({ ...snapshot, rounds: 3 }, anchor, identity, 'completed')
      .compilation,
    'unconfirmed'
  );
  const phase = projectTurnTools([tool], {
    controlled: false,
    state: { rounds: 1, messages: snapshot.messages },
    offerMidrunIntent: () => false
  });
  assert.equal(phase.scheduleCompileOnly, true);
  assert.deepEqual(phase.tools, []);
  const changed = structuredClone(snapshot);
  changed.messages[2].result.value.preview.localTime = '10:00';
  assert.equal(readOwnerScheduleProposal(changed, anchor, identity, 'completed'), null);
  for (const corrupt of [
    { messages: snapshot.messages.slice(0, 2) },
    { messages: [snapshot.messages[0], { role: 'assistant', content: '已创建定时任务' }] },
    {
      messages: [
        snapshot.messages[0],
        { role: 'assistant', calls: [call, call] },
        snapshot.messages[2]
      ]
    }
  ])
    assert.equal(readOwnerScheduleProposal(corrupt, anchor, identity, 'completed'), null);
  first = false;
  await assert.rejects(tool.execute(daily, { callId: call.id }), /OWNER_SCHEDULE_PROPOSAL_INVALID/);
  assert.equal(tool.reconcile(), null);
});

test('owner proposal is visible regardless of wording only if Host registered it, and withdrawn after first round', () => {
  const names = [{ name: OWNER_SCHEDULE_TOOL }, { name: 'calculate_change' }];
  for (const question of [
    'Morning update, Nasdaq',
    '明早',
    '每天上午九点',
    'plain ordinary conversation'
  ]) {
    const menu = planResearchToolMenu({ question });
    const phase = {
      controlled: false,
      state: { messages: [], rounds: 0 },
      researchProfile: undefined,
      offerMidrunIntent: () => false,
      toolMenu: menu
    };
    assert.ok(
      projectTurnTools(names, phase).tools.some((tool) => tool.name === OWNER_SCHEDULE_TOOL)
    );
    assert.ok(projectTurnTools(names.slice(1), phase).rejects(OWNER_SCHEDULE_TOOL));
    assert.equal(
      projectTurnTools(names, { ...phase, state: { messages: [], rounds: 1 } }).tools.some(
        (tool) => tool.name === OWNER_SCHEDULE_TOOL
      ),
      false
    );
  }
});

test('compiler output is only a bounded structured draft, not permission to modify timing, email or execute', () => {
  const good = {
    schemaVersion: 'owner-schedule-compiled@1',
    objective: '研究目标',
    focus: '范围',
    timeWindow: '执行前12小时',
    sources: '已授权原始来源',
    report: '结构及日期',
    evidence: '说明缺失'
  };
  assert.match(compileSchedulePrompt(JSON.stringify(good)), /执行前12小时/);
  for (const bad of [
    { ...good, localTime: '10:00' },
    { ...good, recipient: 'test@example.invalid' },
    { ...good, sources: '' },
    { ...good, evidence: 'x'.repeat(601) },
    'saved',
    undefined
  ]) {
    assert.equal(compileSchedulePrompt(typeof bad === 'string' ? bad : JSON.stringify(bad)), null);
  }
});

// The old chat regex positives/negatives were about routing the whole
// utterance. Only structured localTime now has a deterministic parser.
test('spoken Chinese and mixed-digit structured clocks retain all research text', () => {
  for (const [clock, localTime] of [
    ['早上 九点', '09:00'],
    ['上午十点', '10:00'],
    ['十一点半', '11:30'],
    ['中午十二点', '12:00'],
    ['下午两点十五分', '14:15'],
    ['晚上  9 点 半', '21:30'],
    ['二十点零五分', '20:05'],
    ['二十三点五十九分', '23:59'],
    ['零点', '00:00'],
    ['９：３０', '09:30'],
    ['6pm', '18:00'],
    ['20:00', '20:00']
  ]) {
    assert.equal(parseScheduleWallTime(clock), localTime);
    assert.deepEqual(ownerSchedulePreview({ ...daily, localTime: clock }, anchor), {
      kind: 'draft',
      question,
      localTime
    });
  }
  for (const bad of [
    '二十四点',
    '九点六十分',
    '九点七十一分',
    '下午十六点',
    '九点前',
    '上午',
    '每天九点提醒我复盘',
    '25:00',
    '18:70',
    '九点告诉我'
  ])
    assert.equal(parseScheduleWallTime(bad), null, bad);
});
