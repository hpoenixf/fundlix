import assert from 'node:assert/strict';
import test from 'node:test';
import { householdMoney, monthlyEntry, isMonthlyEntry } from '../src/gui/household-entry.mts';
import { balances, facts, monthView } from '../src/household/facts.mts';
import { sample } from '../fixtures/household/demo.mjs';

const input = {
  month: '2026-03',
  income: '12000.01',
  expense: '7000.01',
  interest: '500',
  principal: '1000',
  cash: '10000.50'
};

test('monthly entry converts yuan text exactly and uses the original domain for actual saving', () => {
  const result = facts.parse(monthlyEntry(input));
  assert.equal(result.from, '2026-03-01');
  assert.equal(result.asOf, '2026-03-31');
  assert.equal(result.payments[0].cents, 1200001);
  assert.equal(result.balances[0].cents, 1000050);
  const monthly = monthView(result, '2026-03');
  assert.equal(monthly.knownSavingCents, 450000);
  assert.equal(monthly.afterPrincipalCents, 350000);
  assert.equal(monthly.savingRate, null);
  assert.equal(householdMoney(monthly.knownSavingCents), '4,500.00 元');
  assert.equal(isMonthlyEntry(result), true);
  assert.equal(isMonthlyEntry(facts.parse(sample())), false);
});

test('unknown values are absent, explicit zero is not absent, and invalid cents never enter a draft', () => {
  const result = facts.parse(
    monthlyEntry({ ...input, month: '2024-02', interest: '', principal: '0', cash: '' })
  );
  assert.equal(result.asOf, '2024-02-29');
  assert.equal(result.balances.length, 0);
  assert.equal(balances(result).cashRecorded, false);
  assert.equal(balances(result).debtRecorded, false);
  const zero = facts.parse(monthlyEntry({ ...input, cash: '0' }));
  assert.equal(balances(zero).cashCents, 0);
  assert.equal(balances(zero).cashRecorded, true);
  assert.equal(balances(zero).debtRecorded, false);
  assert.equal(
    result.payments.find((row) => row.kind === 'interest'),
    undefined
  );
  assert.equal(result.payments.find((row) => row.kind === 'principal').cents, 0);
  assert.ok(result.uncovered.includes('未填写贷款利息'));
  assert.equal(monthView(result, '2024-02').complete, false);
  for (const bad of ['-1', '1.005', '1e3', '10000000001', ''])
    assert.throws(() => monthlyEntry({ ...input, income: bad }));
  assert.throws(() => monthlyEntry({ ...input, month: '2026-13' }));
  assert.throws(() => monthlyEntry({ ...input, month: '9999-01' }));
});
