import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import test from 'node:test';
import { depositMaturity } from '../src/finance/planning/deposit-maturity.mts';

const cli = 'src/finance/planning/deposit-maturity-cli.mts';
const fixturePath = 'fixtures/wealth-life/deposit-maturity.json';
const example = () => JSON.parse(readFileSync(fixturePath, 'utf8'));
const run = (change) => depositMaturity({ ...example(), ...change });
const deposit = (maturityDate, proceedsCents = 30000, id = 'term-1') => ({
  id,
  maturityDate,
  proceedsCents
});
const bill = (dueDate, amountCents, id = 'bill-1') => ({ id, dueDate, amountCents });
const column = (report, key) => report.calendar.map((row) => row[key]);
const command = (args, input) =>
  spawnSync(process.execPath, [cli, ...args], { env: {}, encoding: 'utf8', input });

test('a later maturity pays the overdue amount without erasing the January 10 shortfall', () => {
  const report = run({});
  assert.deepEqual(column(report, 'date'), ['2027-01-10', '2027-01-15', '2027-01-20']);
  assert.deepEqual(report.calendar[0], {
    date: '2027-01-10',
    billIds: ['bill-rent'],
    depositIds: [],
    billsDueCents: 30000,
    shortfallCents: 10000,
    maturedCents: 0,
    overduePaidCents: 0,
    availableCents: 0,
    outstandingCents: 10000
  });
  assert.deepEqual(column(report, 'shortfallCents'), [10000, 0, 0]);
  assert.deepEqual(column(report, 'overduePaidCents'), [0, 10000, 0]);
  assert.deepEqual(column(report, 'availableCents'), [0, 20000, 15000]);
  assert.deepEqual(column(report, 'outstandingCents'), [10000, 0, 0]);
});

test('a January 5 maturity removes the January 10 shortfall', () => {
  const report = run({ deposits: [deposit('2027-01-05')] });
  assert.deepEqual(column(report, 'date'), ['2027-01-05', '2027-01-10', '2027-01-20']);
  assert.deepEqual(column(report, 'shortfallCents'), [0, 0, 0]);
  assert.deepEqual(column(report, 'availableCents'), [50000, 20000, 15000]);
});

test('bills come before proceeds maturing on the same date', () => {
  const report = run({ deposits: [deposit('2027-01-10')] });
  assert.deepEqual(report.calendar[0], {
    date: '2027-01-10',
    billIds: ['bill-rent'],
    depositIds: ['term-1'],
    billsDueCents: 30000,
    shortfallCents: 10000,
    maturedCents: 30000,
    overduePaidCents: 10000,
    availableCents: 20000,
    outstandingCents: 0
  });
});

test('unpaid amounts stay outstanding and take proceeds before later bills', () => {
  const report = run({
    openingCashCents: 0,
    deposits: [deposit('2027-01-15', 32000)],
    bills: [bill('2027-01-10', 30000), bill('2027-01-20', 5000, 'bill-2')]
  });
  assert.deepEqual(column(report, 'shortfallCents'), [30000, 0, 3000]);
  assert.deepEqual(column(report, 'outstandingCents'), [30000, 0, 3000]);
  assert.deepEqual(column(report, 'availableCents'), [0, 2000, 0]);
  const never = run({ deposits: [] });
  assert.deepEqual(column(never, 'shortfallCents'), [10000, 5000]);
  assert.deepEqual(column(never, 'outstandingCents'), [10000, 15000]);
});

test('zero opening cash is valid and future proceeds are not available early', () => {
  const report = run({ openingCashCents: 0, bills: [bill('2027-01-14', 1)] });
  assert.equal(report.openingCashCents, 0);
  assert.deepEqual(column(report, 'availableCents'), [0, 29999]);
  assert.deepEqual(column(report, 'shortfallCents'), [1, 0]);
  assert.deepEqual(run({ deposits: [], bills: [] }).calendar, []);
});

test('several entries on one date are totalled and input order does not matter', () => {
  const deposits = [deposit('2028-02-29', 1, 'd-b'), deposit('2028-02-29', 2, 'd-a')];
  const bills = [bill('2028-02-29', 4, 'b-b'), bill('2028-02-29', 8, 'b-a')];
  const report = run({ openingCashCents: 0, deposits, bills });
  assert.deepEqual(report, run({ openingCashCents: 0, deposits: deposits.reverse(), bills }));
  assert.deepEqual(report.calendar[0].depositIds, ['d-a', 'd-b']);
  assert.deepEqual(report.calendar[0].billIds, ['b-a', 'b-b']);
  assert.equal(report.calendar[0].billsDueCents, 12);
  assert.equal(report.calendar[0].maturedCents, 3);
  assert.equal(report.calendar[0].outstandingCents, 9);
});

test('impossible or loosely written calendar dates are rejected', () => {
  for (const date of [
    '2027-02-29',
    '2027-04-31',
    '2027-13-01',
    '2027-00-10',
    '2027-01-00',
    '2027-1-5',
    '2027-01-10T00:00:00Z',
    '',
    20270110,
    null,
    undefined
  ]) {
    assert.throws(() => run({ deposits: [deposit(date)] }), String(date));
    assert.throws(() => run({ bills: [bill(date, 1)] }), String(date));
  }
});

test('missing, negative, fractional, mistyped and oversized amounts are rejected', () => {
  for (const amount of [
    undefined,
    null,
    -1,
    0.5,
    '100',
    true,
    Number.NaN,
    Infinity,
    100_000_000_001,
    Number.MAX_SAFE_INTEGER + 1,
    1e300
  ]) {
    const label = String(amount);
    assert.throws(() => run({ openingCashCents: amount }), label);
    assert.throws(
      () => run({ deposits: [{ ...deposit('2027-01-15'), proceedsCents: amount }] }),
      label
    );
    assert.throws(() => run({ bills: [{ ...bill('2027-01-10', 1), amountCents: amount }] }), label);
  }
});

test('the largest accepted lists still add up to exact safe integers', () => {
  const bills = Array.from({ length: 1000 }, (_, i) =>
    bill('2027-01-10', 100_000_000_000, 'bill-' + i)
  );
  const report = run({ openingCashCents: 0, deposits: [], bills });
  assert.equal(report.calendar[0].outstandingCents, 100_000_000_000_000);
  assert.ok(Number.isSafeInteger(report.calendar[0].billsDueCents));
  assert.throws(() => run({ bills: [...bills, bill('2027-01-10', 1, 'one-more')] }));
});

test('duplicate IDs are rejected within and across deposits and bills', () => {
  assert.throws(() => run({ deposits: [deposit('2027-01-05'), deposit('2027-01-15')] }));
  assert.throws(() => run({ bills: [bill('2027-01-10', 1), bill('2027-01-20', 1)] }));
  assert.throws(() =>
    run({ deposits: [deposit('2027-01-05', 1, 'same')], bills: [bill('2027-01-10', 1, 'same')] })
  );
});

test('unsupported currency, unknown fields and wrong shapes are rejected', () => {
  for (const change of [
    { currency: 'USD' },
    { currency: 'cny' },
    { currency: undefined },
    { schemaVersion: 'deposit-maturity@2' },
    { deposits: undefined },
    { deposits: {} },
    { bills: 'none' },
    { bills: [null] },
    { interestBps: 100 },
    { deposits: [{ ...deposit('2027-01-15'), currency: 'USD' }] },
    { bills: [{ ...bill('2027-01-10', 1), id: '' }] },
    { bills: [{ dueDate: '2027-01-10', amountCents: 1 }] }
  ])
    assert.throws(() => run(change), JSON.stringify(change));
  for (const value of [null, [], 'text', 1]) assert.throws(() => depositMaturity(value));
});

test('offline CLI replays the fixture from the example, a file or standard input', () => {
  const fromExample = command(['--example']);
  assert.equal(fromExample.status, 0, fromExample.stderr);
  assert.deepEqual(JSON.parse(fromExample.stdout), run({}));
  assert.equal(command([fixturePath]).stdout, fromExample.stdout);
  assert.equal(command(['-'], readFileSync(fixturePath, 'utf8')).stdout, fromExample.stdout);
});

test('offline CLI fails without a report on bad arguments or input', () => {
  for (const [args, input] of [
    [[]],
    [['--example', 'extra']],
    [['missing-file.json']],
    [['-'], '{'],
    [['-'], ''],
    [['-'], '[]'],
    [['-'], JSON.stringify({ ...example(), currency: 'USD' })]
  ]) {
    const result = command(args, input);
    assert.equal(result.status, 1, String(args));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Usage: deposit-maturity-cli\.mts/);
  }
});

test('raw nested integer tokens are checked before deposit calculations', () => {
  for (const [field, value] of [
    ['openingCashCents', '100000000000.000001'],
    ['proceedsCents', '30000.0000000000001'],
    ['amountCents', '30000.0000000000001'],
    ['amountCents', '-1e-400'],
    ['openingCashCents', '"20000"']
  ]) {
    const raw = readFileSync(fixturePath, 'utf8').replace(
      new RegExp('"' + field + '": \\d+'),
      '"' + field + '": ' + value
    );
    const result = command(['-'], raw);
    assert.equal(result.status, 1, field + '=' + value);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Usage: deposit-maturity-cli/);
  }
  const raw = readFileSync(fixturePath, 'utf8');
  const result = command(
    ['-'],
    raw
      .replace('"openingCashCents": 20000', '"openingCashCents": 2e4')
      .replace('"amountCents": 30000', '"amountCents": 30000.00')
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), run({}));
});

test('file input rejects a numeric token that underflows to zero', () => {
  const dir = mkdtempSync(resolve('test-output-raw-int-'));
  try {
    const file = join(dir, 'input.json');
    writeFileSync(
      file,
      '{"schemaVersion":"deposit-maturity@1","currency":"CNY","openingCashCents":100,"deposits":[],"bills":[{"id":"b-1","dueDate":"2027-01-10","amountCents":1e-400}]}'
    );
    const result = spawnSync(process.execPath, [cli, file], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.notEqual(result.stderr, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
