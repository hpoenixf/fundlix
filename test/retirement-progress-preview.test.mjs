import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewRetirementProgress } from '../src/finance/planning/retirement-progress-review.mts';
import { householdRetirementProgressPreview } from '../src/household/retirement-progress-preview.mts';
import { retirementProgressExample } from '../src/household/retirement-progress-example.mts';

test('synthetic example preview matches the current pure review without persisting', () => {
  const input = retirementProgressExample();
  const before = JSON.stringify(input);
  const v = householdRetirementProgressPreview(input);
  assert.equal(v.mode, 'manual-retirement-progress-preview');
  assert.equal(v.persisted, false);
  assert.deepEqual(v.progress, reviewRetirementProgress(input));
  assert.equal(JSON.stringify(input), before);
  assert.deepEqual(householdRetirementProgressPreview(input), v);
  assert.equal(v.progress.contributions.originalPlan.minimumMonthlySavingCents, '333334');
  assert.equal(v.progress.contributions.retirementNeed.minimumMonthlySavingCents, '555556');
  assert.equal(v.progress.cashFloor.retirementNeed.firstShortfall.shortfallCents, '155556');
});

test('rejects malformed contracts, extra fields, currency or oversized input', () => {
  for (const input of [
    undefined,
    null,
    { ...retirementProgressExample(), version: 'invented' },
    { ...retirementProgressExample(), schemaVersion: 'bad' },
    {
      ...retirementProgressExample(),
      attribution: { ...retirementProgressExample().attribution, currency: 'USD' }
    },
    { data: 'x'.repeat(16001) }
  ]) {
    assert.throws(() => householdRetirementProgressPreview(input), { code: 'HOUSEHOLD_INVALID' });
  }
});

test('missing budget evidence stays unknown, not a confirmed plan', () => {
  const input = retirementProgressExample();
  input.cashBudget = null;
  const v = householdRetirementProgressPreview(input);
  assert.equal(v.progress.cashFloor.retirementNeed.status, 'unknown');
  assert.equal(v.progress.cashFloor.retirementNeed.firstShortfall, null);
  assert.equal(v.persisted, false);
});

test('sample is freshly cloned and cannot mutate later examples', () => {
  const input = retirementProgressExample();
  input.attribution.events.push({});
  assert.equal(retirementProgressExample().attribution.events.length, 0);
});
