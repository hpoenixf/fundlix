import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);
const example = { monthlyPrice: '100.00', annualPrice: '900.00' };

function cli(args, input) {
  return spawnSync(process.execPath, ['src/finance/subscription-break-even-cli.mts', ...args], {
    cwd: root,
    encoding: 'utf8',
    input
  });
}

function compare(input) {
  const result = cli(['--input', '-'], JSON.stringify(input));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  return JSON.parse(result.stdout);
}

test('documented fixture returns six-month costs and a nine-month break-even', () => {
  const result = cli(['--input', 'fixtures/finance/subscription-break-even.json']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    breakEvenMonths: 9,
    expectedMonths: 6,
    monthlyCost: '600.00',
    annualCost: '900.00',
    cheaperPlan: 'monthly'
  });
});

test('nine months is a tie; twelve months favors one annual payment', () => {
  assert.deepEqual(compare({ ...example, expectedMonths: 9 }), {
    breakEvenMonths: 9,
    expectedMonths: 9,
    monthlyCost: '900.00',
    annualCost: '900.00',
    cheaperPlan: 'equal'
  });
  const fullYear = compare({ ...example, expectedMonths: 12 });
  assert.equal(fullYear.monthlyCost, '1200.00');
  assert.equal(fullYear.annualCost, '900.00');
  assert.equal(fullYear.cheaperPlan, 'annual');
});

test('missing duration reports only the breakpoint', () => {
  assert.deepEqual(compare(example), { breakEvenMonths: 9 });
});

test('fractional breakpoint and cent-level comparisons do not round costs or change the winner', () => {
  const result = compare({ monthlyPrice: '0.10', annualPrice: '0.30', expectedMonths: 3 });
  assert.equal(result.monthlyCost, '0.30');
  assert.equal(result.cheaperPlan, 'equal');
  assert.deepEqual(compare({ monthlyPrice: '20.00', annualPrice: '150.00' }), {
    breakEvenMonths: 7.5
  });
  assert.deepEqual(compare({ monthlyPrice: '10', annualPrice: '150' }), {
    breakEvenMonths: 15
  });
});

test('zero usage does not imply a refund of the prepaid year; free monthly plans are explicit', () => {
  const zero = compare({ ...example, expectedMonths: 0 });
  assert.equal(zero.monthlyCost, '0.00');
  assert.equal(zero.annualCost, '900.00');
  assert.equal(zero.cheaperPlan, 'monthly');
  assert.deepEqual(compare({ monthlyPrice: '0', annualPrice: '900' }), {
    breakEvenMonths: null
  });
  assert.deepEqual(compare({ monthlyPrice: '0', annualPrice: '0' }), {
    breakEvenMonths: 0
  });
});

test('invalid input fails without emitting a result or assuming an annual renewal', () => {
  for (const input of [
    null,
    [],
    {},
    { ...example, monthlyPrice: '-1' },
    { ...example, annualPrice: '900.001' },
    { ...example, annualPrice: 900 },
    ...[-1, 1.5, 13, null, '6'].map((expectedMonths) => ({ ...example, expectedMonths }))
  ]) {
    const result = cli(['--input', '-'], JSON.stringify(input));
    assert.equal(result.status, 1, JSON.stringify(input));
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.trim());
  }
  for (const result of [cli(['--input', '-'], '{bad'), cli(['--input']), cli([])]) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.trim());
  }
});
