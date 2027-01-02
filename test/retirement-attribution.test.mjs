import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewRetirementAttribution } from '../src/household/retirement-attribution.mts';
const base = {
  schemaVersion: 'retirement-attribution@1',
  currency: 'CNY',
  annualNetReturnBps: 0,
  annualInflationBps: 0,
  targetId: 'retirement',
  openingAsOf: '2026-01-31',
  closingAsOf: '2027-01-31',
  accounts: [
    { id: 'a', purpose: 'target', source: 'a scope' },
    { id: 'b', purpose: 'target', source: 'b scope' },
    { id: 'c', purpose: 'other', source: 'other scope' }
  ],
  plan: { openingCents: '18000000', contributionCents: '3600000', source: 'plan' },
  opening: { accountIds: ['a', 'b'], cents: '18000000', source: 'opening' },
  closing: { accountIds: ['a', 'b'], cents: '18000000', source: 'closing' },
  coverage: {
    contribution: 'contrib coverage',
    valuation: 'valuation coverage',
    transfer: 'transfer coverage'
  },
  events: []
};
const e = (kind, change) => ({
  id: kind,
  kind,
  date: '2026-07-01',
  currency: 'CNY',
  source: 'fixture ' + kind,
  ...change
});
const call = (changes = {}) => reviewRetirementAttribution({ ...base, ...changes });
test('confirmed stopped saving', () => {
  const v = call();
  assert.equal(v.differenceCents, '-3600000');
  assert.equal(v.components.contributionVariance, '-3600000');
  assert.equal(v.components.valuation, '0');
  assert.equal(v.status, 'reconciled');
});
test('confirmed actual market loss', () => {
  const v = call({
    events: [
      e('contribution', { accountId: 'a', cents: '3600000' }),
      e('valuation', { accountId: 'a', cents: '-3600000' })
    ]
  });
  assert.equal(v.components.contributionVariance, '0');
  assert.equal(v.components.valuation, '-3600000');
  assert.equal(v.unattributedCents, '0');
});
test('closing only leaves all causal components unknown', () => {
  const v = call({
    opening: null,
    coverage: { contribution: null, valuation: null, transfer: null }
  });
  assert.equal(v.differenceCents, '-3600000');
  assert.equal(v.unattributedCents, '-3600000');
  assert.equal(v.status, 'incomplete');
  assert.ok(Object.values(v.components).every((x) => x === null));
  assert.ok(Object.values(v.observedCents).every((x) => x === null));
});
test('outgoing transfer affects target; same-target transfer nets to zero', () => {
  const v = call({
    events: [
      e('contribution', { accountId: 'a', cents: '3600000' }),
      e('transfer', { fromAccountId: 'a', toAccountId: 'c', cents: '3600000' }),
      e('transfer', { id: 'inner', fromAccountId: 'a', toAccountId: 'b', cents: '500000' })
    ]
  });
  assert.equal(v.components.transfer, '-3600000');
  assert.equal(v.components.valuation, '0');
  assert.equal(v.status, 'reconciled');
  assert.equal(v.evidence.find((x) => x.id === 'inner').targetEffectCents, '0');
  assert.equal(
    v.evidence.find((x) => x.id === 'transfer').classification,
    'transfer-not-valuation'
  );
});
test('partial evidence and residual are never falsely reconciled', () => {
  const v = call({
    coverage: { ...base.coverage, contribution: null },
    events: [e('contribution', { accountId: 'a', cents: '200000' })]
  });
  assert.equal(v.observedCents.contribution, '200000');
  assert.equal(v.components.contributionVariance, null);
  assert.equal(v.status, 'incomplete');
  assert.equal(call({ closing: { ...base.closing, cents: '17999999' } }).status, 'unreconciled');
  const zeroResidual = call({
    closing: { ...base.closing, cents: '21600000' },
    coverage: { ...base.coverage, contribution: null }
  });
  assert.equal(zeroResidual.unattributedCents, '0');
  assert.equal(zeroResidual.status, 'incomplete');
});
test('opening variance remains separate from current-period performance', () => {
  const v = call({
    opening: { ...base.opening, cents: '17000000' },
    closing: { ...base.closing, cents: '17000000' }
  });
  assert.equal(v.components.openingVariance, '-1000000');
  assert.equal(v.unattributedCents, '0');
});
test('reject invalid dates, duplicate events, wrong scope, currency and amounts', () => {
  const valid = e('contribution', { accountId: 'a', cents: '100' });
  for (const events of [
    [valid, valid],
    [{ ...valid, date: base.openingAsOf }],
    [{ ...valid, date: '2027-02-01' }],
    [{ ...valid, currency: 'USD' }],
    [{ ...valid, accountId: 'c' }],
    [{ ...valid, cents: '1000000000001' }],
    [{ ...valid, cents: '1.1' }],
    [e('transfer', { fromAccountId: 'a', toAccountId: 'undeclared', cents: '10' })]
  ])
    assert.throws(() => call({ events }));
  assert.throws(() => call({ closing: { ...base.closing, accountIds: ['a'] } }));
  assert.throws(() => call({ events: [e('valuation', { accountId: 'c', cents: '-100' })] }));
});
