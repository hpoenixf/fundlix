// Fixed synthetic example for the manual retirement progress preview.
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
const example = {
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

export function retirementProgressExample() {
  return structuredClone(example);
}
