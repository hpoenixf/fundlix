import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const fixture = 'fixtures/finance/emergency-runway.json';
const example = JSON.parse(readFileSync(fixture, 'utf8'));

function run(data) {
  return spawnSync(
    process.execPath,
    ['src/finance/emergency-runway-cli.mts', '--input', data ? '-' : fixture],
    {
      input: data && JSON.stringify(data),
      encoding: 'utf8'
    }
  );
}

function result(data) {
  const response = run(data);
  assert.equal(response.status, 0, response.stderr);
  return JSON.parse(response.stdout);
}

test('counts whole months after commitments and excludes locked cash', () => {
  const expected = { status: 'known', availableCash: 45000, wholeMonths: 7, remainingCash: 3000 };
  assert.deepEqual(result(), expected);
  assert.deepEqual(result({ ...example, lockedCash: 0 }), expected);
});

test('missing or zero spending gives unknown runway', () => {
  for (const monthlyEssentialSpending of [undefined, null, 0]) {
    assert.deepEqual(result({ ...example, monthlyEssentialSpending }), {
      status: 'unknown',
      availableCash: 45000,
      wholeMonths: null,
      remainingCash: null
    });
  }
});

test('commitments beyond liquid cash leave no spendable balance', () => {
  assert.deepEqual(result({ ...example, committedCash: 61000 }), {
    status: 'known',
    availableCash: 0,
    wholeMonths: 0,
    remainingCash: 0
  });
});

test('rejects invalid amounts instead of silently rounding or coercing them', () => {
  for (const invalid of [
    { liquidCash: -1 },
    { committedCash: 0.5 },
    { monthlyEssentialSpending: '6000' }
  ]) {
    const response = run({ ...example, ...invalid });
    assert.equal(response.status, 1);
    assert.equal(response.stdout, '');
    assert.match(response.stderr, /nonnegative safe integer/);
  }
});
