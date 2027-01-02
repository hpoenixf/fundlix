import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { reviewRetirementProgress } from '../src/finance/planning/retirement-progress-review.mts';
const attribution = {
  schemaVersion: 'retirement-attribution@1',
  currency: 'CNY',
  annualNetReturnBps: 0,
  annualInflationBps: 0,
  targetId: 'retirement',
  openingAsOf: '2026-01-31',
  closingAsOf: '2027-01-31',
  accounts: [{ id: 'a', purpose: 'target', source: 'scope' }],
  plan: { openingCents: '18000000', contributionCents: '3600000', source: 'plan' },
  opening: { accountIds: ['a'], cents: '18000000', source: 'opening' },
  closing: { accountIds: ['a'], cents: '18000000', source: 'closing' },
  coverage: { contribution: 'all contrib', valuation: 'all valuation', transfer: 'all transfer' },
  events: []
};
const evidence = { kind: 'synthetic', ref: 'cash floor fixture' };
const budgetPlan = {
  asOf: '2027-01-31',
  assets: [
    { id: 'cash', kind: 'liquid-cash', availableFrom: null, cents: 1000000, source: evidence }
  ],
  floor: { cents: 1000000, source: evidence },
  events: [
    {
      id: 'income',
      kind: 'income',
      start: 1,
      end: 12,
      cents: 400000,
      status: 'confirmed',
      source: evidence
    },
    {
      id: 'retirement-saving',
      kind: 'saving',
      start: 1,
      end: 12,
      cents: 300000,
      status: 'confirmed',
      source: evidence
    }
  ]
};
const base = {
  schemaVersion: 'retirement-progress@1',
  attribution,
  contributions: {
    planStartMonth: '2026-01',
    planMonths: 120,
    openingPrincipal: '180000',
    plannedMonthlySaving: '3000',
    requiredPrincipal: '780000',
    budget: { kind: 'total', monthlyAmount: '4000' }
  },
  cashBudget: {
    targetId: 'retirement',
    coverageSource: 'budget coverage',
    savingEventId: 'retirement-saving',
    plan: budgetPlan
  }
};
const call = (updates = {}) => reviewRetirementProgress({ ...base, ...updates });
test('two targets and actual first shortfall', () => {
  const v = call();
  assert.equal(v.attribution.differenceCents, '-3600000');
  assert.equal(v.contributions.continuedPrincipalCents, '50400000');
  assert.equal(v.contributions.originalPlan.minimumMonthlySavingCents, '333334');
  assert.equal(v.contributions.retirementNeed.minimumMonthlySavingCents, '555556');
  assert.equal(v.cashFloor.originalPlan.status, 'within-checked-horizon');
  assert.equal(v.cashFloor.originalPlan.checkedMonths, 12);
  assert.equal(v.cashFloor.originalPlan.beyondHorizon, 'unverified');
  assert.deepEqual(v.cashFloor.retirementNeed.firstShortfall, {
    month: 1,
    date: '2027-02-28',
    shortfallCents: '155556'
  });
});
test('annual saving event can cover a shorter remaining review horizon', () => {
  const contributions = { ...base.contributions, planMonths: 18 };
  const annual = call({ contributions });
  assert.equal(annual.cashFloor.originalPlan.checkedMonths, 6);
  assert.equal(annual.cashFloor.originalPlan.beyondHorizon, 'not-applicable');
  assert.deepEqual(annual.cashFloor.originalPlan.firstShortfall, {
    month: 1,
    date: '2027-02-28',
    shortfallCents: '500000'
  });
  const withSavingEnd = (end) => ({
    ...base.cashBudget,
    plan: {
      ...budgetPlan,
      events: budgetPlan.events.map((event) =>
        event.kind === 'saving' ? { ...event, end } : event
      )
    }
  });
  assert.deepEqual(
    annual.cashFloor,
    call({ contributions, cashBudget: withSavingEnd(6) }).cashFloor
  );
  assert.throws(
    () => call({ contributions, cashBudget: withSavingEnd(5) }),
    /RETIREMENT_PROGRESS_BUDGET_SAVING_MISMATCH/
  );
});
test('cash buffer moves first shortfall to month two', () => {
  const v = call({
    cashBudget: {
      ...base.cashBudget,
      plan: { ...budgetPlan, assets: [{ ...budgetPlan.assets[0], cents: 1200000 }] }
    }
  });
  assert.deepEqual(v.cashFloor.retirementNeed.firstShortfall, {
    month: 2,
    date: '2027-03-31',
    shortfallCents: '111112'
  });
});
test('opening shortfall is month zero', () => {
  const v = call({
    cashBudget: {
      ...base.cashBudget,
      plan: { ...budgetPlan, assets: [{ ...budgetPlan.assets[0], cents: 999999 }] }
    }
  });
  assert.deepEqual(v.cashFloor.originalPlan.firstShortfall, {
    month: 0,
    date: '2027-01-31',
    shortfallCents: '1'
  });
});
test('missing budget and incomplete evidence stay unknown', () => {
  assert.equal(call({ cashBudget: null }).cashFloor.retirementNeed.status, 'unknown');
  assert.equal(
    call({ cashBudget: { ...base.cashBudget, coverageSource: null } }).cashFloor.originalPlan
      .status,
    'unknown'
  );
  const v = call({ attribution: { ...attribution, closing: null } });
  assert.equal(v.contributions.actualPrincipalCents, null);
  assert.equal(v.cashFloor.retirementNeed.status, 'unknown');
});
test('reject mismatched plan, scope, period and competing actual balance', () => {
  for (const x of [
    { attribution: { ...attribution, plan: { ...attribution.plan, openingCents: '17999999' } } },
    {
      attribution: { ...attribution, plan: { ...attribution.plan, contributionCents: '3599999' } }
    },
    { attribution: { ...attribution, closingAsOf: '2027-01-30' } },
    { contributions: { ...base.contributions, actualPrincipal: '99999' } },
    { cashBudget: { ...base.cashBudget, targetId: 'other' } },
    {
      cashBudget: {
        ...base.cashBudget,
        plan: {
          ...budgetPlan,
          events: budgetPlan.events.map((x) => (x.kind === 'saving' ? { ...x, cents: 299999 } : x))
        }
      }
    },
    { attribution: { ...attribution, closing: { ...attribution.closing, accountIds: ['other'] } } }
  ])
    assert.throws(() => call(x));
});
test('partial attribution does not invent explanation', () => {
  const v = call({
    attribution: {
      ...attribution,
      coverage: { contribution: null, valuation: null, transfer: null }
    }
  });
  assert.equal(v.attribution.status, 'incomplete');
  assert.equal(v.attribution.components.contributionVariance, null);
  assert.equal(v.contributions.retirementNeed.minimumMonthlySavingCents, '555556');
});
test('simulation leaves supplied inputs unchanged', () => {
  const original = JSON.stringify(base);
  call();
  assert.equal(JSON.stringify(base), original);
});
test('explicit CLI progress input uses exactly the same current trial', () => {
  const r = spawnSync(
    process.execPath,
    [
      '--no-experimental-sqlite',
      'src/finance/planning/retirement-gap-cli.mts',
      '--progress-input',
      '-'
    ],
    { encoding: 'utf8', env: {}, input: JSON.stringify(base) }
  );
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { mode: 'manual-progress-review', ...call() });
});
