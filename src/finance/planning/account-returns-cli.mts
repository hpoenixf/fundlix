import { readFileSync } from 'node:fs';
import { accountReturns } from './account-returns.mts';

const usage =
  'Usage: account-returns-cli.mts --example | FILE | - | --timing-example (single-currency, dated external cashflows and balances)';
const args = process.argv.slice(2);
try {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log(usage);
    process.exit(0);
  }
  if (args.length !== 1) throw Error();
  if (args[0] === '--timing-example') {
    const { accountDepositTimingExample } = await import('./account-return-timing-example.mts');
    console.log(JSON.stringify(accountDepositTimingExample(), null, 2));
    process.exit(0);
  }
  const sample = args[0] === '--example';
  const input = sample
    ? new URL('../../../fixtures/wealth-life/account-return-top-up.json', import.meta.url)
    : args[0] === '-'
      ? 0
      : args[0];
  console.log(
    JSON.stringify(
      {
        mode: sample ? 'synthetic' : 'user-supplied',
        ...accountReturns(JSON.parse(readFileSync(input, 'utf8')))
      },
      null,
      2
    )
  );
} catch {
  console.error(usage);
  process.exitCode = 1;
}
