import { readFileSync } from 'node:fs';
import { compareRentalOffers } from './rental-offers.mts';

const usage = 'Usage: rental-offers-cli.mts --example | FILE | -';
const args = process.argv.slice(2);
try {
  if (args.length !== 1) throw Error();
  if (args[0] === '--help' || args[0] === '-h') {
    console.log(`${usage}
See fixtures/wealth-life/rental-offers.json for a synthetic input.
The offers array must contain two distinct IDs with currency CNY and equal termMonths (1–1200).
List rentByMonthCents in lease order, using 0 for each free month.
Set rentPaymentTiming to "month-start" (first rent due at move-in) or "month-end".
Both refundableDepositCents and nonRefundableUpfrontFeesCents are due at move-in.
Write each amount as a non-negative integer literal up to 100000000000 cents.`);
  } else {
    const source =
      args[0] === '--example'
        ? new URL('../../../fixtures/wealth-life/rental-offers.json', import.meta.url)
        : args[0] === '-'
          ? 0
          : args[0];
    // Check the original literals before a sub-cent fraction can round to an integer.
    const input = JSON.parse(
      readFileSync(source, 'utf8'),
      (_key, value, context?: { source: string }) => {
        if (typeof value === 'number' && !/^\d+$/.test(context?.source ?? '')) throw Error();
        return value;
      }
    );
    console.log(JSON.stringify(compareRentalOffers(input), null, 2));
  }
} catch {
  console.error(
    'Expected two equal-term CNY offers with one rent per month and month-start or month-end timing. ' +
      'Rent, deposit and upfront fees must be non-negative whole cents. ' +
      usage
  );
  process.exitCode = 1;
}
