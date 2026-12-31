import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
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

test('raw integer tokens cannot silently round or underflow before runway calculation', () => {
  const command = (input) =>
    spawnSync(process.execPath, ['src/finance/emergency-runway-cli.mts', '--input', '-'], {
      input,
      encoding: 'utf8'
    });
  for (const [field, token] of [
    ['liquidCash', '9007199254740990.1'],
    ['committedCash', '9007199254740990.1'],
    ['monthlyEssentialSpending', '1e-400'],
    ['monthlyEssentialSpending', '-1e-400'],
    ['liquidCash', '9007199254740992'],
    ['liquidCash', '"100"']
  ]) {
    const raw = JSON.stringify({
      liquidCash: 100,
      committedCash: 0,
      monthlyEssentialSpending: 10,
      [field]: 'TOKEN'
    }).replace('"TOKEN"', token);
    const response = command(raw);
    assert.equal(response.status, 1, field + '=' + token);
    assert.equal(response.stdout, '');
    assert.match(response.stderr, /nonnegative safe integer/);
  }
  assert.deepEqual(
    JSON.parse(
      command('{"liquidCash":1e2,"committedCash":10e-1,"monthlyEssentialSpending":12.00}').stdout
    ),
    { status: 'known', availableCash: 99, wholeMonths: 8, remainingCash: 3 }
  );
  assert.equal(
    JSON.parse(
      command(
        '{"liquidCash":100,"committedCash":0,"monthlyEssentialSpending":0e-400,"lockedCash":0.5}'
      ).stdout
    ).status,
    'unknown'
  );
});

test('file input rejects a numeric token that underflows to zero', () => {
  const dir = mkdtempSync(resolve('test-output-raw-int-'));
  try {
    const file = join(dir, 'input.json');
    writeFileSync(file, '{"liquidCash":100,"committedCash":0,"monthlyEssentialSpending":1e-400}');
    const result = spawnSync(
      process.execPath,
      ['src/finance/emergency-runway-cli.mts', '--input', file],
      { encoding: 'utf8' }
    );
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.notEqual(result.stderr, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
