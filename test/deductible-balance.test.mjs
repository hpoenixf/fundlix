import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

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
