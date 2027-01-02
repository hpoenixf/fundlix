import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectCashEvents } from '../src/finance/planning/cash-events.mts';
import { compareCashEventScenario } from '../src/finance/planning/cash-event-scenario.mts';

const cli = 'src/finance/planning/cash-event-scenario-cli.mts';
const path = 'fixtures/wealth-life/cash-event-scenario.v1.json';
const fixture = () => JSON.parse(readFileSync(path, 'utf8'));
const command = (input, options = {}) =>
  spawnSync(process.execPath, [cli, '--input', input], { encoding: 'utf8', env: {}, ...options });

test('member-specific pauses replace only the two original income occurrences', () => {
  const input = fixture();
  const result = compareCashEventScenario(input);
  assert.deepEqual(result.baseline, projectCashEvents(input.baseline));
  assert.deepEqual(result.baseline.totals, {
    inflowCents: '3000000',
    outflowCents: '1300001',
    netCents: '1699999'
  });
  assert.equal(result.scenario.basis, 'assumed');
  assert.deepEqual(result.scenario.totals, {
    inflowCents: '2000000',
    outflowCents: '1300001',
    netCents: '699999'
  });
  assert.deepEqual(result.delta, {
    inflowCents: '-1000000',
    outflowCents: '0',
    netCents: '-1000000'
  });
  assert.deepEqual(
    result.suppressed.map(({ event, pauseIds }) => [event.id, event.actor, event.date, pauseIds]),
    [
      ['member-a-income', 'member-a', '2028-02-29', ['stop-a']],
      ['member-b-income', 'member-b', '2028-03-31', ['stop-b']]
    ]
  );
  assert.deepEqual(
    result.scenario.events
      .filter((row) => row.direction === 'inflow')
      .map((row) => [row.actor, row.date]),
    [
      ['member-a', '2028-01-31'],
      ['member-b', '2028-01-31'],
      ['member-b', '2028-02-29'],
      ['member-a', '2028-03-31']
    ]
  );
});

test('shared outflow and paired transfer retain original evidence and count only once', () => {
  const input = fixture();
  input.baseline.events.push(structuredClone(input.baseline.events[2]));
  const result = compareCashEventScenario(input);
  assert.deepEqual(result, compareCashEventScenario(fixture()));
  assert.deepEqual(
    result.scenario.events.filter((row) => row.direction === 'outflow'),
    result.baseline.events.filter((row) => row.direction === 'outflow')
  );
  assert.equal(result.scenario.events.filter((row) => row.id === 'shared-living').length, 3);
  assert.deepEqual(result.scenario.transfers, result.baseline.transfers);
  assert.equal(result.scenario.transfers.complete[0].amountCents, '300000');
  assert.equal(result.suppressed[0].event.source.ref, 'fixture:member-a-income');
  assert.equal(result.suppressed[0].event.basis, 'confirmed');
});

test('replayed changes and their order do not affect the result; conflicting IDs reject', () => {
  const input = fixture();
  const expected = compareCashEventScenario(input);
  input.pauses.push({ ...input.pauses[0] });
  input.pauses.reverse();
  assert.deepEqual(compareCashEventScenario(input), expected);
  input.pauses.push({ ...input.pauses[0], from: '2028-01-01' });
  assert.throws(() => compareCashEventScenario(input), /CASH_SCENARIO_DUPLICATE_CONFLICT/);
  const malformed = fixture();
  malformed.pauses[0].id = 'stop-a\n';
  assert.throws(() => compareCashEventScenario(malformed), /CASH_SCENARIO_IDENTITY/);
});

test('overlapping distinct changes suppress one occurrence once, with both references', () => {
  const input = fixture();
  input.pauses.push({ ...input.pauses[0], id: 'overlap', from: '2028-02-29' });
  const result = compareCashEventScenario(input);
  assert.deepEqual(result.scenario.totals, compareCashEventScenario(fixture()).scenario.totals);
  assert.deepEqual(result.suppressed[0].pauseIds, ['overlap', 'stop-a']);
  assert.equal(result.suppressed.length, 2);
});

test('wrong member, unknown original identity, outflows and transfers are never paused', () => {
  for (const update of [
    { actor: 'member-b' },
    { eventId: 'unknown' },
    { eventId: 'shared-living', actor: 'household' },
    { eventId: 'move-debit', actor: 'household' }
  ]) {
    const input = fixture();
    Object.assign(input.pauses[0], update);
    assert.throws(() => compareCashEventScenario(input), /CASH_SCENARIO_TARGET/);
  }
});

test('bad, outside or empty occurrence windows fail without guessing dates', () => {
  for (const [update, reason] of [
    [{ from: '2027-02-29' }, /CASH_EVENT_DATE/],
    [{ from: '2027-12-31' }, /CASH_SCENARIO_WINDOW/],
    [{ from: '2028-02-29', through: '2028-02-28' }, /CASH_EVENT_WINDOW/],
    [{ from: '2028-02-01', through: '2028-02-28' }, /CASH_SCENARIO_NO_OCCURRENCE/]
  ]) {
    const input = fixture();
    Object.assign(input.pauses[0], update);
    assert.throws(() => compareCashEventScenario(input), reason);
  }
});

test('missing amounts still reject, while explicitly paused zero is a zero difference', () => {
  const input = fixture();
  input.baseline.events[0].amount = '0';
  input.pauses = [input.pauses[0]];
  const result = compareCashEventScenario(input);
  assert.equal(result.delta.netCents, '0');
  assert.equal(result.suppressed[0].event.amountCents, '0');
  delete input.baseline.events[0].amount;
  assert.throws(() => compareCashEventScenario(input), /CASH_EVENT_AMOUNT/);
});

test('unchanged baseline and hypothetical results are independent snapshots', () => {
  const input = fixture();
  const expected = fixture();
  const result = compareCashEventScenario(input);
  assert.deepEqual(input, expected);
  result.scenario.events[0].source.ref = 'different';
  result.scenario.transfers.complete[0].amountCents = '0';
  result.suppressed[0].event.source.ref = 'different';
  assert.deepEqual(result.baseline, projectCashEvents(expected.baseline));
  input.pauses = [];
  const same = compareCashEventScenario(input);
  assert.deepEqual(same.scenario.totals, same.baseline.totals);
  assert.equal(same.delta.netCents, '0');
});

test('actual CLI cold file and stdin read agree; leap anchors are time-zone independent', () => {
  const a = command(path, { env: { TZ: 'America/New_York' } });
  const b = command(path, { env: { TZ: 'Pacific/Kiritimati' } });
  const c = command('-', { input: JSON.stringify(fixture()) });
  for (const result of [a, b, c]) assert.equal(result.status, 0, result.stderr);
  assert.equal(a.stdout, b.stdout);
  assert.equal(a.stdout, c.stdout);
  assert.deepEqual(JSON.parse(a.stdout), compareCashEventScenario(fixture()));
  const bad = fixture();
  bad.pauses[0].actor = 'member-b';
  const refused = command('-', { input: JSON.stringify(bad) });
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout, '');
  assert.equal(refused.stderr.trim(), 'CASH_SCENARIO_TARGET');
});
