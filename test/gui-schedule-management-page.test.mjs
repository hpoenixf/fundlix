import assert from 'node:assert/strict';
import test from 'node:test';
import {
  scheduleRows,
  readScheduleManagement,
  researchQuestionRevisionLabel
} from '../dist/browser/schedule-management-page.mjs';

test('management has readable status, schedule and last execution for different task kinds', () => {
  const rows = scheduleRows({
    schemaVersion: 'schedule-management-view@1',
    items: [
      {
        kind: 'daily-watch',
        id: 'watch-1',
        title: '复核基金日报',
        state: 'enabled',
        localTime: '08:00',
        timeZone: 'Asia/Shanghai',
        latest: { date: '2026-12-10', state: 'completed' },
        capabilities: { edit: true }
      },
      { kind: 'daily-digest', id: 'digest', state: 'needs-review' }
    ]
  });
  assert.equal(rows[0].title, '复核基金日报');
  assert.equal(rows[0].stateLabel, '已启用');
  assert.equal(rows[0].stateTone, 'positive');
  assert.equal(rows[0].lastRunTone, 'positive');
  assert.equal(rows[0].when, '08:00 · 北京时间');
  assert.equal(rows[0].lastRun, '2026-12-10 · 已完成 · 当时研究问题版本未核实');
  assert.equal(rows[0].capabilities.edit, true);
  assert.equal(rows[1].title, '邮件摘要');
  assert.equal(rows[1].lastRun, '还没有执行记录');
  assert.equal(rows[1].stateTone, 'attention');
  assert.equal(rows[1].lastRunTone, 'neutral');
});

test('configuration and latest execution use independent status tones; unknown never looks positive', () => {
  const states = [
    ['enabled', 'positive'],
    ['completed', 'positive'],
    ['confirmed', 'progress'],
    ['running', 'progress'],
    ['submitted', 'progress'],
    ['paused', 'neutral'],
    ['cancelled', 'neutral'],
    ['needs-review', 'attention'],
    ['autorun-off', 'attention'],
    ['delivery-unavailable', 'attention'],
    ['missed', 'error'],
    ['failed', 'error'],
    ['new-state', 'neutral']
  ];
  const rows = scheduleRows({
    schemaVersion: 'schedule-management-view@1',
    items: states.map(([state], i) => ({
      kind: 'daily-watch',
      id: String(i),
      state,
      latest: { date: '2026-12-10', state: 'failed' }
    }))
  });
  assert.deepEqual(
    rows.map((row) => row.stateTone),
    states.map(([, tone]) => tone)
  );
  assert.equal(rows[0].stateLabel, '已启用');
  assert.equal(rows[0].lastRun, '2026-12-10 · 未完成 · 当时研究问题版本未核实');
  assert.equal(rows[0].lastRunTone, 'error');
  assert.equal(rows.at(-1).stateLabel, '等待更新');
});

test('one-time tasks show a dated execution only when the account read model supplies one', () => {
  const once = { kind: 'once', id: 'synthetic-once', state: 'completed' };
  const [finished, waiting] = scheduleRows({
    schemaVersion: 'schedule-management-view@1',
    items: [
      { ...once, latest: { date: '2027-03-04', state: 'completed' } },
      { ...once, id: 'synthetic-next', state: 'confirmed' }
    ]
  });
  assert.equal(finished.lastRun, '2027-03-04 · 已完成');
  assert.equal(waiting.lastRun, '还没有执行记录');
});

test('digest history tells transport acceptance from inbox delivery and keeps configuration independent', () => {
  const statuses = {
    pending: ['邮件待处理', 'progress'],
    accepted: ['邮件服务已接收，尚未核实送达', 'progress'],
    'not-dispatched': ['邮件未发出', 'error'],
    unknown: ['发送结果未知，不会自动重发', 'attention'],
    unavailable: ['无可发送的正文', 'attention'],
    empty: ['没有纳入摘要的追踪', 'neutral'],
    future: ['等待更新', 'neutral']
  };
  for (const [state, [label, tone]] of Object.entries(statuses)) {
    const [digest, watch] = scheduleRows({
      schemaVersion: 'schedule-management-view@1',
      items: ['daily-digest', 'daily-watch'].map((kind) => ({
        id: kind,
        kind,
        state: 'paused',
        latest: { date: '2026-12-09', state }
      }))
    });
    assert.equal(digest.lastRun, '2026-12-09 · ' + label);
    assert.equal(digest.lastRunTone, tone);
    assert.equal(digest.stateLabel, '已暂停');
    assert.equal(digest.stateTone, 'neutral');
    assert.doesNotMatch(watch.lastRun, /邮件|收件箱/);
    assert.doesNotMatch(digest.lastRun, /已送达/);
  }
});

test('scheduled instants use the task timezone; wall times and unspecified zones are not converted', () => {
  const when = (fields) =>
    scheduleRows({
      schemaVersion: 'schedule-management-view@1',
      items: [{ kind: 'once', id: 'fixture', state: 'confirmed', ...fields }]
    })[0].when;
  const instant = '2026-12-31T17:20:30.000Z';
  assert.equal(
    when({ scheduledAt: instant, timeZone: 'Asia/Shanghai' }),
    '2027-01-01 01:20:30 · 北京时间'
  );
  assert.equal(when({ scheduledAt: instant, timeZone: 'UTC' }), '2026-12-31 17:20:30 · UTC');
  assert.equal(
    when({ scheduledAt: '2026-07-01T12:00:00Z', timeZone: 'America/New_York' }),
    '2026-07-01 08:00:00 · America/New_York'
  );
  assert.equal(
    when({ scheduledAt: '2026-12-01T12:00:00Z', timeZone: 'America/New_York' }),
    '2026-12-01 07:00:00 · America/New_York'
  );
  assert.equal(
    when({ scheduledAt: '2026-12-22 08:00', timeZone: 'Asia/Shanghai' }),
    '2026-12-22 08:00 · 北京时间'
  );
  assert.equal(when({ scheduledAt: instant }), instant);
  assert.equal(when({ scheduledAt: instant, timeZone: 'invalid/zone' }), instant);
  assert.equal(when({ scheduledAt: 'bad', timeZone: 'UTC' }), 'bad · UTC');
});

test('unavailable data cannot look like an authoritative empty list', () => {
  assert.throws(() => scheduleRows({ error: 'SCHEDULE_MANAGEMENT_UNAVAILABLE' }));
  assert.throws(() => scheduleRows({ schemaVersion: 'schedule-management-view@1' }));
  assert.deepEqual(scheduleRows({ schemaVersion: 'schedule-management-view@1', items: [] }), []);
});

test('reads the required list first before opening a competing details connection', async () => {
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const calls = [];
  const result = readScheduleManagement({
    readMain: async () => {
      calls.push('main');
      await held;
      return { items: [{ kind: 'daily-watch', id: 'watch', questionRevision: 1 }] };
    },
    readDetails: async () => {
      calls.push('details');
      return {
        items: [{ id: 'watch', question: '合成追踪', questionRevision: 1 }],
        digest: { available: true }
      };
    }
  });
  await Promise.resolve();
  assert.deepEqual(calls, ['main']);
  release();
  const projection = await result;
  assert.deepEqual(calls, ['main', 'details']);
  assert.equal(projection.data.items[0].title, '合成追踪');
  assert.equal(projection.digestAvailable, true);
});

test('failed, stale or unavailable details cannot erase the verified required list', async () => {
  const data = { items: [{ kind: 'daily-watch', id: 'watch' }] };
  const result = await readScheduleManagement({
    readMain: async () => data,
    readDetails: async () => {
      throw Error('fixture details unavailable');
    }
  });
  assert.deepEqual(result, {
    data: { ...data, detailsUnavailable: true },
    digestAvailable: false
  });
  assert.deepEqual(
    await readScheduleManagement({
      readMain: async () => data,
      readDetails: () => assert.fail('stale tab'),
      isCurrent: () => false
    }),
    { data, digestAvailable: false }
  );
  await assert.rejects(
    readScheduleManagement({
      readMain: async () => {
        throw Error('authoritative list unavailable');
      },
      readDetails: () => assert.fail('redundant detail fetch')
    }),
    /authoritative list unavailable/
  );
});

test('historical question revisions are visible, but do not stand for the whole task configuration', () => {
  const item = { kind: 'daily-watch', id: 'fixture', state: 'enabled', questionRevision: 3 };
  const rows = scheduleRows({
    schemaVersion: 'schedule-management-view@1',
    items: [1, 3, undefined, 5].map((questionRevision) => ({
      ...item,
      latest: { date: '2026-12-10', state: 'completed', questionRevision }
    }))
  });
  assert.match(rows[0].lastRun, /研究问题第 1 版（旧版）/);
  assert.match(rows[1].lastRun, /研究问题第 3 版$/);
  assert.match(rows[2].lastRun, /当时研究问题版本未核实/);
  assert.match(rows[3].lastRun, /当时研究问题版本未核实/);
  assert.equal(researchQuestionRevisionLabel(undefined, 1), '当时研究问题版本未核实');
});
test('optional later details cannot label the earlier management projection after a question change', async () => {
  const item = {
    kind: 'daily-watch',
    id: 'fixture',
    state: 'enabled',
    questionRevision: 1,
    latest: { date: '2026-12-10', state: 'completed', questionRevision: 1 }
  };
  const data = { schemaVersion: 'schedule-management-view@1', items: [item] };
  const read = (questionRevision, question) =>
    readScheduleManagement({
      readMain: async () => data,
      readDetails: async () => ({ items: [{ id: 'fixture', questionRevision, question }] })
    });
  const stale = await read(2, 'different current entity');
  assert.deepEqual(stale.data, { ...data, detailsUnavailable: true });
  const current = await read(1, 'same question');
  assert.equal(current.data.items[0].title, 'same question');
});

test('unknown revisions cannot attach a Daily Watch label; an immutable once and digest keep their existing behavior', async () => {
  const items = [
    { kind: 'daily-watch', id: 'daily', state: 'enabled' },
    { kind: 'once', id: 'once', state: 'confirmed' },
    { kind: 'daily-digest', id: 'digest', state: 'enabled' }
  ];
  const view = { schemaVersion: 'schedule-management-view@1', items };
  const details = [
    { id: 'daily', question: 'unverified later title' },
    { id: 'once', question: 'immutable one-time title' },
    { id: 'digest', question: 'not a Watch title' }
  ];
  const result = await readScheduleManagement({
    readMain: async () => view,
    readDetails: async () => ({ items: details })
  });
  assert.equal(result.data.detailsUnavailable, true);
  assert.equal(result.data.items[0].title, undefined);
  assert.equal(result.data.items[1].title, 'immutable one-time title');
  assert.equal(result.data.items[2].title, undefined);
  for (const malformed of [0, -1, 1.5, '1', null]) {
    const data = { ...view, items: [{ ...items[0], questionRevision: malformed }] };
    const checked = await readScheduleManagement({
      readMain: async () => data,
      readDetails: async () => ({ items: [{ ...details[0], questionRevision: malformed }] })
    });
    assert.equal(checked.data.items[0].title, undefined);
    assert.equal(checked.data.detailsUnavailable, true);
  }
});

test('an immutable once keeps the original date/state and title despite surplus revision metadata', async () => {
  const once = {
    kind: 'once',
    id: 'once',
    state: 'completed',
    latest: { date: '2027-03-04', state: 'completed' }
  };
  const data = { schemaVersion: 'schedule-management-view@1', items: [once] };
  const result = await readScheduleManagement({
    readMain: async () => data,
    readDetails: async () => ({
      items: [{ id: 'once', question: 'immutable once', questionRevision: 1 }]
    })
  });
  assert.equal(result.data.items[0].title, 'immutable once');
  assert.equal(result.data.detailsUnavailable, undefined);
  assert.equal(scheduleRows(result.data)[0].lastRun, '2027-03-04 · 已完成');
  assert.equal(
    scheduleRows({
      ...data,
      items: [{ ...once, questionRevision: 1, latest: { ...once.latest, questionRevision: 1 } }]
    })[0].lastRun,
    '2027-03-04 · 已完成'
  );
});
