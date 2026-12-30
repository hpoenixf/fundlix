import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const fixture = 'fixtures/wealth-life/recurring-bill-annual-total.v1.json';

function run(data) {
  return spawnSync(
    process.execPath,
    ['src/finance/planning/recurring-bill-annual-total-cli.mts', '--input', data ? '-' : fixture],
    { input: typeof data === 'string' ? data : JSON.stringify(data), encoding: 'utf8' }
  );
}

function checkTotal(data, expected) {
  const result = run(data);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), expected);
}

test('the example totals 150000 cents over 12 payments', () => {
  checkTotal(undefined, { paymentCents: 12500, paymentsPerYear: 12, annualTotalCents: 150000 });
});

test('a single payment keeps the original amount', () => {
  checkTotal(
    { paymentCents: 12500, paymentsPerYear: 1 },
    { paymentCents: 12500, paymentsPerYear: 1, annualTotalCents: 12500 }
  );
});

test('a zero payment totals zero', () => {
  checkTotal(
    { paymentCents: 0, paymentsPerYear: 12 },
    { paymentCents: 0, paymentsPerYear: 12, annualTotalCents: 0 }
  );
});

for (const field of ['paymentCents', 'paymentsPerYear']) {
  test(`rejects missing or invalid ${field} without printing a total`, () => {
    for (const value of [undefined, null, '12', -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      const result = run({ paymentCents: 12500, paymentsPerYear: 12, [field]: value });
      assert.equal(result.status, 1);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, new RegExp(field));
    }
  });
}

// Raw JSON on purpose: a JS number literal would round before the CLI sees it.
test('rejects a fractional amount near the safe integer limit', () => {
  const result = run('{"paymentCents":9007199254740990.1,"paymentsPerYear":1}');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /paymentCents/);
});

test('rejects zero payments in a year', () => {
  const result = run({ paymentCents: 12500, paymentsPerYear: 0 });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /paymentsPerYear/);
});

test('rejects a total that would overflow the safe integer range', () => {
  const result = run({ paymentCents: Number.MAX_SAFE_INTEGER, paymentsPerYear: 2 });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /annualTotalCents/);
});

test('rejects malformed JSON without printing a total', () => {
  const result = run('{not json');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Invalid JSON/);
});
