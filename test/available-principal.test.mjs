import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { calculateAvailablePrincipal } from '../src/finance/planning/available-principal.mts';
import { projectRetirementGap } from '../src/finance/planning/retirement-gap.mts';
import { syntheticRetirementExample } from '../src/finance/planning/retirement-example.mts';

const fixtureUrl = new URL('../fixtures/wealth-life/available-principal.v1.json', import.meta.url);
const fixture = JSON.parse(readFileSync(fixtureUrl, 'utf8'));
const reference = JSON.parse(
  readFileSync(new URL('../fixtures/wealth-life/reference-cases.v1.json', import.meta.url), 'utf8')
);
const cny = (data) => ({ ...data, currency: 'CNY' });
const asset = (id, kind, amount) => cny({ id, kind, amount });
const reserve = (id, assetId, purpose, amount) => cny({ id, assetId, purpose, amount });
const liabilities = (id, amount) => cny({ id, amount });
const whole = (value) => String(value) + '.00';

function referenceInput(h, allocations = h.allocations) {
  const assets = [];
  for (const [kind, value] of Object.entries(h.assets)) {
    const mapped = {
      cash: 'cash',
      restrictedFinancialAssets: 'restricted-financial',
      primaryHome: 'non-investable'
    }[kind];
    assert.ok(mapped, 'A new reference asset needs explicit classification');
    assets.push(asset(kind, mapped, whole(value)));
  }
  return {
    ...fixture,
    assets,
    reservations: Object.entries(allocations).map(([id, amount]) =>
      reserve(id, 'cash', id === 'reserve' ? 'emergency' : 'education', whole(amount))
    )
  };
}

test('real calculator executes all five independent W01 reference amounts and same-asset counterexample', () => {
  for (const h of reference.households) {
    const before = referenceInput(h);
    const copy = structuredClone(before);
    const { totals, scope } = calculateAvailablePrincipal(before);
    assert.equal(scope, 'listed-snapshot-only');
    assert.equal(totals.investableAssets, whole(h.expected.investable));
    assert.equal(totals.occupiedInvestable, whole(h.expected.occupied));
    assert.equal(
      totals.availableRetirementPrincipal,
      whole(h.expected.availableRetirementPrincipal)
    );
    if (h.expected.availableCash !== undefined)
      assert.equal(totals.availableCash, whole(h.expected.availableCash));
    assert.deepEqual(before, copy);
  }
  const h = reference.households[0];
  const control = reference.sameAssetsDifferentObligations;
  assert.equal(
    calculateAvailablePrincipal(referenceInput(h, control.alternativeAllocations)).totals
      .availableRetirementPrincipal,
    whole(control.expectedAvailableRetirementPrincipal)
  );
});

test('100k minus 30k and 20k: home counts for net assets only, debt not automatically due today', () => {
  assert.deepEqual(calculateAvailablePrincipal(fixture).totals, {
    grossAssets: '900000.00',
    liabilities: '0.00',
    netAssets: '900000.00',
    investableAssets: '100000.00',
    occupiedInvestable: '50000.00',
    availableCash: '50000.00',
    availableRetirementPrincipal: '50000.00'
  });
  const debt = { ...fixture, liabilities: [liabilities('mortgage', '200000.01')] };
  const result = calculateAvailablePrincipal(debt);
  assert.equal(result.totals.netAssets, '699999.99');
  assert.equal(result.totals.availableRetirementPrincipal, '50000.00');
  // Only an explicitly declared near-term repayment reservation draws on cash.
  const withDue = {
    ...debt,
    reservations: [
      ...debt.reservations,
      reserve('payment', 'synthetic-cash', 'near-term', '1000.01')
    ]
  };
  assert.equal(
    calculateAvailablePrincipal(withDue).totals.availableRetirementPrincipal,
    '48999.99'
  );
  assert.equal(calculateAvailablePrincipal(withDue).totals.netAssets, '699999.99');
});

test('same explicit reservation replays exactly once; distinct non-overlapping slices do not merge', () => {
  const repeated = {
    ...fixture,
    reservations: [...fixture.reservations, { ...fixture.reservations[0], amount: '30000' }]
  };
  assert.deepEqual(calculateAvailablePrincipal(repeated), calculateAvailablePrincipal(fixture));
  const both = {
    ...fixture,
    reservations: [
      reserve('first', 'synthetic-cash', 'education', '100.01'),
      reserve('second', 'synthetic-cash', 'education', '100.01')
    ]
  };
  assert.equal(calculateAvailablePrincipal(both).totals.occupiedInvestable, '200.02');
  assert.equal(calculateAvailablePrincipal(both).totals.availableRetirementPrincipal, '99799.98');
  for (const changed of [{ amount: '30000.01' }, { purpose: 'other' }, { assetId: 'other-cash' }]) {
    const conflict = {
      ...repeated,
      assets: [...fixture.assets, asset('other-cash', 'cash', '100000')],
      reservations: [...repeated.reservations, { ...fixture.reservations[0], ...changed }]
    };
    assert.throws(() => calculateAvailablePrincipal(conflict), /PRINCIPAL_RESERVATION_CONFLICT/);
  }
  assert.throws(
    () => calculateAvailablePrincipal({ ...both, distinctReservationsNonOverlapping: false }),
    /PRINCIPAL_OVERLAP_UNKNOWN/
  );
});

test('declared fully restricted assets overlap only their own reservations; investments are not cash', () => {
  const input = {
    ...fixture,
    assets: [
      asset('cash', 'cash', '20000.11'),
      asset('fund', 'financial', '60000.22'),
      asset('locked', 'restricted-financial', '10000.33'),
      asset('frozen-cash', 'restricted-cash', '10000.34')
    ],
    reservations: [
      reserve('locked-education', 'locked', 'education', '10000.33'),
      reserve('frozen-emergency', 'frozen-cash', 'emergency', '9999.99'),
      reserve('cash-emergency', 'cash', 'emergency', '10000.01'),
      reserve('fund-tuition', 'fund', 'education', '10000.02')
    ]
  };
  const result = calculateAvailablePrincipal(input);
  assert.deepEqual(result.totals, {
    grossAssets: '100001.00',
    liabilities: '0.00',
    netAssets: '100001.00',
    investableAssets: '100001.00',
    occupiedInvestable: '40000.70',
    availableCash: '10000.10',
    availableRetirementPrincipal: '60000.30'
  });
  assert.equal(result.assets[2].occupiedInvestable, '10000.33');
  assert.equal(result.assets[3].occupiedInvestable, '10000.34');
  assert.equal(result.assets[1].availableCash, '0.00');
  assert.equal(result.assets[1].availableRetirementPrincipal, '50000.20');
});

test('misbound or overallocated reservations fail even on wholly restricted assets', () => {
  for (const assetId of ['unknown', 'synthetic-home'])
    assert.throws(
      () =>
        calculateAvailablePrincipal({
          ...fixture,
          reservations: [reserve('x', assetId, 'other', '1')]
        }),
      /PRINCIPAL_RESERVATION_ASSET/
    );
  const assetRow = asset('restricted', 'restricted-financial', '100.00');
  assert.throws(
    () =>
      calculateAvailablePrincipal({
        ...fixture,
        assets: [assetRow],
        reservations: [
          reserve('a', 'restricted', 'education', '60'),
          reserve('b', 'restricted', 'emergency', '40.01')
        ]
      }),
    /PRINCIPAL_OVERALLOCATED_ASSET/
  );
  assert.throws(
    () =>
      calculateAvailablePrincipal({ ...fixture, assets: [...fixture.assets, fixture.assets[0]] }),
    /PRINCIPAL_DUPLICATE_ASSET/
  );
  const debt = liabilities('same-loan', '1');
  assert.throws(
    () => calculateAvailablePrincipal({ ...fixture, liabilities: [debt, debt] }),
    /PRINCIPAL_DUPLICATE_LIABILITY/
  );
});

test('unknown, missing, unsafe numeric, fractional-cent or non-CNY amount never becomes zero or a number', () => {
  for (const value of [null, undefined, 0, 9007199254740990.1, '1.001', '-1', '1e3']) {
    for (const key of ['assets', 'liabilities', 'reservations']) {
      const input = structuredClone({ ...fixture, liabilities: [liabilities('loan', '3')] });
      input[key][0].amount = value;
      assert.throws(() => calculateAvailablePrincipal(input), /PRINCIPAL_AMOUNT/);
    }
  }
  const noAmount = structuredClone(fixture);
  delete noAmount.assets[0].amount;
  assert.throws(() => calculateAvailablePrincipal(noAmount), /PRINCIPAL_INPUT/);
  for (const key of ['assets', 'liabilities', 'reservations']) {
    const input = structuredClone({ ...fixture, liabilities: [liabilities('loan', '3')] });
    input[key][0].currency = 'USD';
    assert.throws(() => calculateAvailablePrincipal(input), /PRINCIPAL_CURRENCY/);
    delete input[key][0].currency;
    assert.throws(() => calculateAvailablePrincipal(input), /PRINCIPAL_INPUT/);
  }
  assert.throws(
    () => calculateAvailablePrincipal({ ...fixture, currency: 'HKD' }),
    /PRINCIPAL_CURRENCY/
  );
  assert.throws(
    () => calculateAvailablePrincipal({ ...fixture, asOf: '2027-02-29' }),
    /PRINCIPAL_DATE/
  );
});

test('exact integer cents at a large amount, explicit zero and negative net assets', () => {
  const precise = {
    ...fixture,
    assets: [asset('cash', 'cash', '9007199254740990.01')],
    liabilities: [liabilities('loan', '9007199254740990.02')],
    reservations: [reserve('specific-cent', 'cash', 'other', '0.01')]
  };
  assert.equal(
    calculateAvailablePrincipal(precise).totals.availableRetirementPrincipal,
    '9007199254740990.00'
  );
  assert.equal(calculateAvailablePrincipal(precise).totals.netAssets, '-0.01');
  const zero = { ...fixture, assets: [asset('cash', 'cash', '0')], reservations: [] };
  assert.equal(calculateAvailablePrincipal(zero).totals.availableCash, '0.00');
});

test('calculated 180k principal fits the unchanged retirement input and original independent gap', () => {
  const h = reference.households.find((household) => household.id === 'pension-bridge');
  const result = calculateAvailablePrincipal(referenceInput(h));
  const example = syntheticRetirementExample(false).input;
  assert.equal(result.totals.availableRetirementPrincipal, '180000.00');
  assert.deepEqual(
    projectRetirementGap({
      ...example,
      availableRetirementPrincipal: result.totals.availableRetirementPrincipal
    }),
    projectRetirementGap(example)
  );
});

test('actual CLI file and stdin produce identical outputs across timezones; bad input is bounded', () => {
  const cli = fileURLToPath(
    new URL('../src/finance/planning/available-principal-cli.mts', import.meta.url)
  );
  const path = fileURLToPath(fixtureUrl);
  const run = (input, tz, args = ['--input', '-']) =>
    spawnSync(process.execPath, [cli, ...args], {
      input,
      encoding: 'utf8',
      env: { ...process.env, TZ: tz }
    });
  const file = run(undefined, 'Asia/Shanghai', ['--input', path]);
  const stdin = run(readFileSync(fixtureUrl), 'America/New_York');
  assert.equal(file.status, 0, file.stderr);
  assert.equal(stdin.status, 0, stdin.stderr);
  assert.equal(file.stdout, stdin.stdout);
  const reported = JSON.parse(file.stdout);
  assert.deepEqual(reported, calculateAvailablePrincipal(fixture));
  assert.equal(reported.scope, 'listed-snapshot-only');
  assert.deepEqual(reported.basis, {
    completeness: 'not-verified',
    investable: 'financial-assets-including-restricted',
    liabilities: 'net-assets-only; reserve near-term payments explicitly',
    reservations: 'same ID, asset, purpose and amount; distinct IDs declared non-overlapping',
    retirementPrincipal: 'unoccupied investable valuation, not verified liquid cash'
  });
  const invalid = run(JSON.stringify({ ...fixture, currency: 'other' }), 'UTC');
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.equal(invalid.stderr.trim(), 'PRINCIPAL_CURRENCY');
  const missingFile = run(undefined, 'UTC', ['--input', path + '.not-present']);
  assert.equal(missingFile.status, 1);
  assert.equal(missingFile.stdout, '');
  assert.equal(missingFile.stderr.trim(), 'PRINCIPAL_INVALID_INPUT');
  const help = run(undefined, 'UTC', ['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--input FILE\|-/);
});
