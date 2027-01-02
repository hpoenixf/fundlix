import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

const fixture = 'fixtures/wealth-life/deductible-balance.v1.json';

function run(data) {
  return spawnSync(
    process.execPath,
    ['src/finance/planning/deductible-balance-cli.mts', '--input', data ? '-' : fixture],
    { input: JSON.stringify(data), encoding: 'utf8' }
  );
}

function checkBalance(data, remainingCents) {
  const result = run(data);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { remainingCents });
}

test('the example leaves 80000 cents after applying the credit', () => {
  checkBalance(undefined, 80000);
});

test('explicit zero credit leaves the whole deductible', () => {
  checkBalance({ annualDeductibleCents: 200000, creditedCents: 0 }, 200000);
});

test('credit at or above the deductible leaves zero', () => {
  for (const creditedCents of [200000, 200001]) {
    checkBalance({ annualDeductibleCents: 200000, creditedCents }, 0);
  }
});

for (const field of ['annualDeductibleCents', 'creditedCents']) {
  test(`rejects missing or invalid ${field} without printing a balance`, () => {
    for (const value of [undefined, null, '100', -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      const result = run({ annualDeductibleCents: 200000, creditedCents: 120000, [field]: value });
      assert.equal(result.status, 1);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, new RegExp(field));
    }
  });
}

function runRaw(input, path = '-') {
  return spawnSync(
    process.execPath,
    ['src/finance/planning/deductible-balance-cli.mts', '--input', path],
    { input, encoding: 'utf8' }
  );
}

function rejectRaw(result, field) {
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), `${field} must be a nonnegative safe integer`);
}

test('rejects mathematical fractions that JSON.parse rounds or underflows before deduction', () => {
  for (const field of ['annualDeductibleCents', 'creditedCents']) {
    for (const token of [
      '0.5',
      '9007199254740990.1',
      '1e-400',
      '-1e-400',
      '9007199254740992',
      '"100"'
    ]) {
      const input = JSON.stringify({
        annualDeductibleCents: 9007199254740991,
        creditedCents: 0,
        [field]: 'TOKEN'
      }).replace('"TOKEN"', token);
      rejectRaw(runRaw(input), field);
    }
  }
});

test('exact integer notation and safe upper bounds keep the original deduction contract', () => {
  for (const [input, remainingCents] of [
    ['{"annualDeductibleCents":2e5,"creditedCents":1.2e5}', 80000],
    ['{"annualDeductibleCents":12.00,"creditedCents":10e-1}', 11],
    ['{"annualDeductibleCents":9007199254740991.0,"creditedCents":0e-400}', 9007199254740991],
    ['{"annualDeductibleCents":100,"creditedCents":-0e-400}', 100],
    ['{"annualDeductibleCents":0,"creditedCents":9007199254740991}', 0],
    [
      '{"annualDeductibleCents":12,"creditedCents":1,"ignored":{"annualDeductibleCents":1e-400}}',
      11
    ]
  ]) {
    const result = runRaw(input);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { remainingCents });
  }
  const invalid = runRaw('{"annualDeductibleCents":');
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.equal(invalid.stderr.trim(), 'Invalid JSON');
  // An unrelated nested integer must not launder an invalid root token.
  for (const input of [
    '{"annualDeductibleCents":1e-400,"creditedCents":0,"ignored":{"annualDeductibleCents":0}}',
    '{"ignored":{"annualDeductibleCents":0},"creditedCents":0,"annualDeductibleCents":1e-400}'
  ]) {
    rejectRaw(runRaw(input), 'annualDeductibleCents');
  }
});

test('regular file input rejects a rounded fraction and preserves exact integer notation', () => {
  const dir = mkdtempSync(resolve('test-output-raw-deductible-'));
  try {
    const path = join(dir, 'input.json');
    writeFileSync(
      path,
      '{"annualDeductibleCents":9007199254740991,"creditedCents":9007199254740990.1}'
    );
    rejectRaw(runRaw(undefined, path), 'creditedCents');
    writeFileSync(path, '{"annualDeductibleCents":2e5,"creditedCents":1.2e5}');
    const result = runRaw(undefined, path);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { remainingCents: 80000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
