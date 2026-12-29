import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compareRentalOffers } from '../src/finance/planning/rental-offers.mts';

const cli = 'src/finance/planning/rental-offers-cli.mts';
const fixturePath = 'fixtures/wealth-life/rental-offers.json';
const fixture = readFileSync(fixturePath, 'utf8');
const [a, b] = JSON.parse(fixture).offers;
const compare = (...offers) => compareRentalOffers({ offers });
const command = (args, input) =>
  spawnSync(process.execPath, [cli, ...args], { env: {}, encoding: 'utf8', input });

test('the lower-cost lease requires more cash at move-in', () => {
  const report = compare(a, b);
  assert.equal(report.currency, 'CNY');
  assert.equal(report.termMonths, 12);
  assert.match(report.depositAssumption, /full deposit refund after the lease.*not guaranteed/i);
  assert.deepEqual(report.offers, [
    {
      id: 'A',
      rentPaymentTiming: 'month-start',
      rentDueAtMoveInCents: 0,
      totalRentCents: 4400000,
      refundableDepositCents: 800000,
      nonRefundableUpfrontFeesCents: 100000,
      totalNonRefundableCostCents: 4500000,
      initialCashCents: 900000,
      effectiveMonthlyCostCents: 375000
    },
    {
      id: 'B',
      rentPaymentTiming: 'month-start',
      rentDueAtMoveInCents: 380000,
      totalRentCents: 4560000,
      refundableDepositCents: 0,
      nonRefundableUpfrontFeesCents: 0,
      totalNonRefundableCostCents: 4560000,
      initialCashCents: 380000,
      effectiveMonthlyCostCents: 380000
    }
  ]);
  assert.deepEqual(report.comparison, {
    totalNonRefundableCost: { lowerOfferId: 'A', differenceCents: 60000 },
    initialCash: { lowerOfferId: 'B', differenceCents: 520000 }
  });
  assert.deepEqual(compare(b, a).comparison, report.comparison);
});

test('a free first month needs less move-in cash than a free final month at equal cost', () => {
  const lastFree = { ...a, id: 'last', rentByMonthCents: a.rentByMonthCents.toReversed() };
  const {
    offers: [first, last],
    comparison
  } = compare(a, lastFree);
  assert.equal(last.rentDueAtMoveInCents, 400000);
  assert.equal(last.initialCashCents, 1300000);
  assert.equal(last.totalNonRefundableCostCents, first.totalNonRefundableCostCents);
  assert.equal(last.effectiveMonthlyCostCents, first.effectiveMonthlyCostCents);
  assert.deepEqual(comparison.totalNonRefundableCost, { lowerOfferId: null, differenceCents: 0 });
  assert.deepEqual(comparison.initialCash, { lowerOfferId: 'A', differenceCents: 400000 });
});

test('month-end rent is still owed, while only fees and the deposit are due at move-in', () => {
  const upfront = { ...b, refundableDepositCents: 200, nonRefundableUpfrontFeesCents: 50 };
  const [start, end] = compare(upfront, {
    ...upfront,
    id: 'end',
    rentPaymentTiming: 'month-end'
  }).offers;
  assert.equal(start.initialCashCents, 380250);
  assert.equal(end.initialCashCents, 250);
  assert.equal(end.rentDueAtMoveInCents, 0);
  assert.equal(end.totalNonRefundableCostCents, start.totalNonRefundableCostCents);
});

test('a deposit and an equal fee tie on cash, but only the fee increases cost', () => {
  const free = { ...b, termMonths: 1, rentByMonthCents: [0] };
  const report = compare(
    { ...free, id: 'deposit', refundableDepositCents: 123 },
    { ...free, id: 'fee', nonRefundableUpfrontFeesCents: 123 }
  );
  assert.deepEqual(
    report.offers.map((o) => o.effectiveMonthlyCostCents),
    [0, 123]
  );
  assert.deepEqual(report.comparison.initialCash, { lowerOfferId: null, differenceCents: 0 });
});

test('round monthly costs half up in cents and compare unrounded lease totals', () => {
  const first = { ...b, termMonths: 2, rentByMonthCents: [101, 102] };
  const report = compare(first, { ...first, id: 'other', nonRefundableUpfrontFeesCents: 1 });
  assert.deepEqual(
    report.offers.map((o) => o.effectiveMonthlyCostCents),
    [102, 102]
  );
  assert.deepEqual(report.comparison.totalNonRefundableCost, {
    lowerOfferId: 'B',
    differenceCents: 1
  });
  const third = { ...b, termMonths: 3, rentByMonthCents: [0, 1, 0] };
  assert.equal(compare(third, { ...third, id: 'other' }).offers[0].effectiveMonthlyCostCents, 0);
});

test('reject invalid amounts in every monetary field, including later rent', () => {
  for (const value of [undefined, null, '1', -1, 0.5, Infinity, 100_000_000_001]) {
    assert.throws(() => compare({ ...a, refundableDepositCents: value }, b));
    assert.throws(() => compare(a, { ...b, nonRefundableUpfrontFeesCents: value }));
    assert.throws(() => compare(a, { ...b, rentByMonthCents: b.rentByMonthCents.with(-1, value) }));
  }
});

test('the longest schedule at the cents ceiling keeps the last cent of fees', () => {
  const maximum = 100_000_000_000;
  const long = {
    ...a,
    termMonths: 1200,
    rentByMonthCents: Array(1200).fill(maximum),
    refundableDepositCents: maximum,
    nonRefundableUpfrontFeesCents: maximum - 1
  };
  const report = compare(long, { ...long, id: 'other', nonRefundableUpfrontFeesCents: maximum });
  assert.equal(report.offers[0].totalNonRefundableCostCents, 120_099_999_999_999);
  assert.equal(report.offers[0].initialCashCents, 299_999_999_999);
  assert.equal(report.comparison.totalNonRefundableCost.differenceCents, 1);
});

test('require exactly two distinct CNY offers with matching positive terms and explicit timing', () => {
  assert.throws(() => compare(a));
  assert.throws(() => compare(a, b, a));
  assert.throws(() => compare(a, a));
  for (const termMonths of [0, 1201]) {
    const term = { termMonths, rentByMonthCents: Array(termMonths).fill(0) };
    assert.throws(() => compare({ ...a, ...term }, { ...b, ...term }));
  }
  for (const change of [
    { currency: 'USD' },
    { currency: undefined },
    { termMonths: 1, rentByMonthCents: [380000] },
    { termMonths: 12.5 },
    { rentByMonthCents: b.rentByMonthCents.slice(1) },
    { rentByMonthCents: [...b.rentByMonthCents, 0] },
    { rentPaymentTiming: undefined },
    { rentPaymentTiming: 'unknown' },
    { freeMonths: 1 }
  ])
    assert.throws(() => compare(a, { ...b, ...change }));
});

test('offline example, file and stdin produce the same comparison', () => {
  for (const args of [['--example'], [fixturePath], ['-']]) {
    const result = command(args, args[0] === '-' ? fixture : undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.deepEqual(JSON.parse(result.stdout), compare(a, b));
  }
});

test('bad input fails without a partial report, even for fractions lost by JSON number parsing', () => {
  for (const [args, input] of [
    [[]],
    [['--example', 'extra']],
    [['-'], '{'],
    [['-'], fixture.replace('800000', '-1')],
    [['-'], fixture.replace('800000', '800000.00000000001')],
    [['-'], fixture.replace('month-start', 'unspecified')]
  ]) {
    const result = command(args, input);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Usage: rental-offers-cli\.mts/);
  }
});
