import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const fixture = 'fixtures/finance/drawdown-period.json';
const { marks } = JSON.parse(readFileSync(fixture, 'utf8'));

function run(series) {
  return spawnSync(
    process.execPath,
    ['src/finance/drawdown-period-cli.mts', '--input', series ? '-' : fixture],
    {
      input: series && JSON.stringify({ marks: series }),
      encoding: 'utf8'
    }
  );
}

function result(series) {
  const response = run(series);
  assert.equal(response.status, 0, response.stderr);
  return JSON.parse(response.stdout);
}

test('the first return to the peak counts, even before a higher mark', () => {
  assert.deepEqual(result(), {
    maxDrawdownPct: 25,
    peak: '2025-02',
    trough: '2025-03',
    firstRecovery: '2025-04',
    recovery: 'recovered'
  });
});

test('an omitted or null month makes the first recovery unverifiable', () => {
  for (const series of [
    marks.filter((mark) => mark.month !== '2025-04'),
    marks.map((mark) => (mark.month === '2025-04' ? { ...mark, value: null } : mark)),
    [...marks.slice(0, 3), { month: '2025-04', value: null }]
  ]) {
    const period = result(series);
    assert.equal(period.maxDrawdownPct, 25);
    assert.equal(period.firstRecovery, null);
    assert.equal(period.recovery, 'gap');
  }
});

test('a larger later decline replaces the recovered period and stays open', () => {
  const period = result([...marks, { month: '2025-06', value: 63 }]);
  assert.deepEqual(period, {
    maxDrawdownPct: 50,
    peak: '2025-05',
    trough: '2025-06',
    firstRecovery: null,
    recovery: 'open'
  });
});

test('December and January are consecutive and zero is an observed value', () => {
  const period = result([
    { month: '2024-12', value: 100 },
    { month: '2025-01', value: 0 },
    { month: '2025-02', value: 101 }
  ]);
  assert.equal(period.maxDrawdownPct, 100);
  assert.equal(period.firstRecovery, '2025-02');
  assert.equal(result(marks.slice(0, 2)).recovery, 'no-drawdown');
});

test('rejects invalid, duplicate and out-of-order marks without a success payload', () => {
  for (const series of [
    [],
    [marks[0], marks[0]],
    [marks[1], marks[0]],
    [{ month: '2025-13', value: 2 }],
    [{ ...marks[0], value: -1 }]
  ]) {
    const response = run(series);
    assert.equal(response.status, 1);
    assert.equal(response.stdout, '');
  }
});
