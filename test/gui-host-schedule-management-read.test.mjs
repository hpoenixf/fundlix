import test from 'node:test';
import assert from 'node:assert/strict';
import { readScheduleManagement } from '../src/gui-host/schedule-management-read.mts';
import { watchView } from '../src/gui-host/daily-watch.mts';

const url = '/api/schedule-management';
const origin = 'https://example.test';
const versions = { emailVersion: null, configVersion: null, digestVersion: null };
const reject = (status, code) => {
  throw Object.assign(new Error(code), { status });
};
const options = { accountDaily: null, versions, reject, digestAvailable: false };
test('account reads are scoped, ordered and project only public schedule fields', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-23T00:00:00Z') });
  const calls = [];
  const row = {
    id: 'r',
    enabled: true,
    timeZone: 'Asia/Shanghai',
    localTime: '09:00',
    history: [],
    question: 'private fixture'
  };
  const records = [
    row,
    { ...row, id: 'x', onceOn: '2000-01-01' },
    { ...row, id: 'y', onceOn: '2099-12-31' }
  ];
  const accountDaily = {
    list: async (v) => {
      assert.deepEqual(v, versions);
      calls.push('list');
      return records;
    },
    digest: {
      describe: async () => {
        calls.push('describe');
        return { localTime: null };
      }
    },
    workerActive: async () => {
      calls.push('worker');
      return true;
    }
  };
  const req = { method: 'GET', headers: {} };
  const result = await readScheduleManagement(req, url, origin, {
    ...options,
    accountDaily,
    available: () => assert.fail('unexpected fallback')
  });
  assert.equal(result.status, 200);
  assert.deepEqual(calls, ['list', 'describe', 'worker']);
  assert.deepEqual(
    result.body.items.map((item) => item.state),
    ['enabled', 'missed', 'confirmed']
  );
  assert.deepEqual(
    result.body.items.slice(1).map((item) => item.capabilities.cancel),
    [false, true]
  );
  assert.doesNotMatch(JSON.stringify(result), /private fixture/);
});
test('unavailable host wins over method; unavailable storage is not converted to an empty list', async () => {
  const request = { method: 'POST', headers: { cookie: 'synthetic' } };
  const ports = {
    ...options,
    scheduleManagement: { handle: () => assert.fail('unexpected read') }
  };
  await assert.rejects(
    readScheduleManagement(request, url, origin, { ...ports, available: async () => false }),
    { status: 404 }
  );
  await assert.rejects(
    readScheduleManagement(request, url, origin, { ...ports, available: async () => true }),
    { status: 405 }
  );
  const result = await readScheduleManagement({ ...request, method: 'GET' }, url, origin, {
    ...ports,
    available: async () => true,
    scheduleManagement: {
      handle: async () =>
        new Response('offline', { status: 503, headers: { 'content-type': 'text/plain' } })
    }
  });
  assert.equal(result.status, 503);
  assert.equal(result.body.toString(), 'offline');
  assert.equal(result.type, 'text/plain');
});

test('account once detail and management retain the immutable date/state contract while recurring rows carry revisions', async () => {
  const day = '2027-03-04',
    config = 'synthetic-config';
  const detail = (id, once) =>
    watchView(
      {
        id,
        question: 'synthetic question',
        local_time: '18:00',
        enabled: 1,
        question_revision: 1,
        email_enabled: 0,
        email_version: null,
        digest_version: null,
        config_version: once ? 'once@1:' + day + ':' + config : config,
        after_ms: 0,
        email_confirmed_at_ms: null,
        archived_at_ms: null
      },
      [
        {
          day,
          instant: Date.parse(day + 'T18:00:00+08:00'),
          watch_id: id,
          question: 'synthetic historical question',
          question_revision: 1,
          conversation_id: 'original',
          message_id: 'original-day',
          run_id: 'original-run',
          baseline: null,
          email_state: 'off',
          status: 'completed'
        }
      ],
      { configVersion: config }
    );
  const once = detail('w' + 'a'.repeat(24), true),
    recurring = detail('w' + 'b'.repeat(24), false);
  const read = async (one) =>
    (
      await readScheduleManagement({ method: 'GET', headers: {} }, url, origin, {
        ...options,
        accountDaily: {
          list: async () => [one, recurring],
          digest: { describe: async () => ({ localTime: null }) },
          workerActive: async () => true
        },
        available: () => assert.fail('unexpected fallback')
      })
    ).body.items;
  const [daily, managed] = await read(once);
  // Same assertion as the existing account PostgreSQL qualification.
  assert.deepEqual(managed.latest, { date: day, state: 'completed' });
  assert.equal(managed.state, 'completed');
  assert.equal(managed.capabilities.cancel, false);
  assert.equal(Object.hasOwn(managed, 'questionRevision'), false);
  assert.equal(Object.hasOwn(once, 'questionRevision'), false);
  assert.equal(Object.hasOwn(once.history[0], 'questionRevision'), false);
  assert.equal(once.history[0].conversationId, 'original');
  assert.equal(once.history[0].messageId, 'original-day');
  assert.equal(daily.questionRevision, 1);
  assert.deepEqual(daily.latest, { date: day, state: 'completed', questionRevision: 1 });
  // The immutable management contract must not depend on missing metadata.
  const [, legacy] = await read({
    ...once,
    questionRevision: 1,
    history: [{ ...once.history[0], questionRevision: 1 }]
  });
  assert.deepEqual(legacy, managed);
});
