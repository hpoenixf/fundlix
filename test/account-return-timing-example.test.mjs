import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { accountDepositTimingExample } from '../src/finance/planning/account-return-timing-example.mts';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12);

test('same fictional market path and total contributions: only moving the deposit changes closing wealth', () => {
  const r = accountDepositTimingExample();
  assert.equal(r.mode, 'synthetic');
  assert.deepEqual(
    r.observations.map((p) => p.index),
    [100, 110, 99]
  );
  assert.equal(r.original.depositDate, '2025-07-01');
  assert.equal(r.movedDeposit.depositDate, '2025-01-01');
  assert.equal(r.original.totalInvestedCents, 20000);
  assert.equal(r.movedDeposit.totalInvestedCents, 20000);
  assert.equal(r.original.closingCents, 18900);
  assert.equal(r.movedDeposit.closingCents, 19800);
  assert.equal(r.original.netGainCents, -1100);
  assert.equal(r.movedDeposit.netGainCents, -200);
  assert.equal(r.closingDifferenceCents, 900);
  assert.deepEqual(
    r.original.investorCashflows.map((f) => f.netCents),
    [-10000, -10000, 18900]
  );
  assert.deepEqual(
    r.movedDeposit.investorCashflows.map((f) => f.netCents),
    [-20000, 19800]
  );
  near(r.original.twr.rate, -0.01);
  near(r.movedDeposit.twr.rate, -0.01);
  near(r.original.xirr.annualRate, -0.07267736796613716);
  near(r.movedDeposit.xirr.annualRate, -0.01);
});

test('no additional deposit is a separate capital control, not a same-capital counterfactual', () => {
  const r = accountDepositTimingExample();
  assert.equal(r.noAdditionalDeposit.totalInvestedCents, 10000);
  assert.equal(r.noAdditionalDeposit.closingCents, 9900);
  assert.equal(r.noAdditionalDeposit.netGainCents, -100);
  near(r.noAdditionalDeposit.twr.rate, -0.01);
  near(r.noAdditionalDeposit.xirr.annualRate, -0.01);
});

test('end-date deposit has no exposure to the prior period; unchanged date has no difference', () => {
  const r = accountDepositTimingExample('2026-01-01');
  assert.equal(r.movedDeposit.closingCents, 19900);
  assert.equal(r.closingDifferenceCents, 1000);
  near(r.movedDeposit.twr.rate, -0.01);
  assert.deepEqual(
    r.movedDeposit.investorCashflows.map((f) => f.netCents),
    [-10000, 9900]
  );
  assert.equal(accountDepositTimingExample('2025-07-01').closingDifferenceCents, 0);
  assert.throws(
    () => accountDepositTimingExample('2025-04-01'),
    /TIMING_EXAMPLE_DATE_NOT_OBSERVED/
  );
  assert.throws(() => accountDepositTimingExample(''), /TIMING_EXAMPLE_DATE_NOT_OBSERVED/);
  r.observations[0].index = 1;
  assert.equal(accountDepositTimingExample().observations[0].index, 100);
});

test('existing CLI exposes explicit synthetic timing example with actual engine output', () => {
  const cli = new URL('../src/finance/planning/account-returns-cli.mts', import.meta.url);
  const run = spawnSync(process.execPath, [fileURLToPath(cli), '--timing-example'], {
    encoding: 'utf8'
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(
    JSON.parse(run.stdout),
    JSON.parse(JSON.stringify(accountDepositTimingExample()))
  );
});
