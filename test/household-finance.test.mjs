import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { cashflowPeriod, ratio } from '../src/household/cashflow-period.mts';
import {
  policyInput,
  policySave,
  policyArchive,
  changePolicy,
  latestPolicies,
  policyView
} from '../src/household/coverage-record.mts';
import { monthlyEntry } from '../src/gui/household-entry.mts';
const month = (month, income, expense, interest = '0') =>
  monthlyEntry({ month, income, expense, interest, cash: '', principal: '30' });
test('monthly ledger and weighted multi-month rate: actual only, no doubles, no fictitious income', () => {
  const jan = month('2025-01', '100', '50'),
    feb = month('2025-02', '300', '90', '10');
  jan.payments.push({
    ...jan.payments[0],
    id: 'redeemed-capital',
    kind: 'transfer',
    cents: 700000
  });
  const r = cashflowPeriod('2025-01', '2025-02', (m) => (m === '2025-01' ? jan : feb));
  assert.deepEqual(
    [
      r.income,
      r.expense,
      r.interest,
      r.knownSavingCents,
      r.afterPrincipalCents,
      r.internalTransfers
    ],
    [40000, 14000, 1000, 25000, 19000, 700000]
  );
  assert.equal(r.savingRate, 0.625);
  assert.equal(r.complete, false);
});
test('no income, no interest declaration, missing period or reversal: no misleading zero/infinite rate', () => {
  for (const i of [-5, 0]) assert.equal(ratio(10, i), null);
  for (const v of [month('2025-01', '0', '50'), month('2025-01', '100', '50', ''), null])
    assert.equal(cashflowPeriod('2025-01', '2025-01', () => v).savingRate, null);
  assert.equal(
    cashflowPeriod('2025-01', '2025-01', () => month('2025-01', '100', '150')).savingRate,
    -0.5
  );
  assert.deepEqual(
    cashflowPeriod('2025-01', '2025-02', (m) => (m === '2025-02' ? month(m, '10', '0') : null))
      .missingMonths,
    ['2025-01']
  );
  assert.equal(cashflowPeriod('2025-01', '2025-04', () => null).observedMonths, 0);
  for (const [a, b] of [
    ['2025-1', '2025-02'],
    ['2025-02', '2025-01'],
    ['2024-01', '2025-01']
  ])
    assert.throws(() => cashflowPeriod(a, b, () => null));
});
const input = {
  type: '医疗险',
  insured: '家人 B',
  currency: 'CNY',
  premiumCents: 50000,
  frequency: 'monthly',
  payFrom: '2024-01-31',
  payThrough: '2024-04-30',
  coverFrom: '2024-01-01',
  coverThrough: '2028-01-01',
  renewalReview: '2027-12-01'
};
test('private policy lifecycle, separate payment/coverage, optimistic revisions, whitelist share and no publication', () => {
  const id = randomUUID(),
    initial = policySave.parse({ action: 'policy-save', id, previous: null, input });
  const one = changePolicy(initial, undefined, () => true);
  const view = policyView(one, '2024-02-01');
  assert.equal(view.nextPremium, '2024-02-29');
  assert.match(view.sharePreview, /医疗险 · 月缴/);
  for (const secret of [id, '500', '家人 B', '2024', '2027', '2028', one.revision])
    assert.ok(!view.sharePreview.includes(secret));
  const edited = changePolicy(
    { ...initial, previous: one.revision, input: { ...input, premiumCents: 60000 } },
    one,
    () => true
  );
  assert.throws(() => changePolicy({ ...initial, previous: one.revision }, edited, () => true), {
    code: 'HOUSEHOLD_CONFLICT'
  });
  assert.throws(
    () => changePolicy({ ...initial, previous: edited.revision }, edited, () => false),
    { code: 'HOUSEHOLD_REVOKED' }
  );
  const archived = changePolicy(
    policyArchive.parse({ action: 'policy-archive', id, previous: edited.revision, confirm: true }),
    edited,
    () => true
  );
  assert.equal(policyView(archived, '2024-02-01').nextPremium, null);
  assert.deepEqual([...latestPolicies([one, edited, archived]).values()], [archived]);
  assert.throws(() =>
    changePolicy({ ...initial, previous: archived.revision }, archived, () => true)
  );
  for (const patch of [
    { document: 'text' },
    { insured: 'example-name' },
    { type: 'unknown' },
    { premiumCents: 1.1 },
    { payThrough: '2023-01-01' },
    { frequency: 'once' }
  ])
    assert.equal(policyInput.safeParse({ ...input, ...patch }).success, false);
});
