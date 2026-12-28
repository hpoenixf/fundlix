import { readFileSync } from 'node:fs';
import { cents, money } from './cashfloor-core.mjs';

const help =
  'Usage: node src/finance/subscription-break-even-cli.mts --input FILE|-\n' +
  'Input: monthlyPrice and annualPrice (decimal strings in the same currency), optional expectedMonths (integer 0–12).\n' +
  'Compares monthly payments with one prepaid year; no renewal, refund or credit is assumed.\n' +
  'A null breakEvenMonths means no finite break-even point.';

function compare(input: unknown) {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('Input must be a JSON object');
  }
  const { monthlyPrice, annualPrice, expectedMonths } = input as Record<string, unknown>;
  const monthly = cents(monthlyPrice, 'monthlyPrice');
  const annual = cents(annualPrice, 'annualPrice');
  // Compare integer cents exactly; the ratio is only an explanatory breakpoint.
  const breakEvenMonths =
    monthly === 0n ? (annual === 0n ? 0 : null) : Number(annual) / Number(monthly);
  if (expectedMonths === undefined) return { breakEvenMonths };
  if (
    typeof expectedMonths !== 'number' ||
    !Number.isInteger(expectedMonths) ||
    expectedMonths < 0 ||
    expectedMonths > 12
  ) {
    throw new Error(
      'expectedMonths must be a whole number from 0 through 12; no annual renewal is assumed'
    );
  }
  const monthlyCost = monthly * BigInt(expectedMonths);
  return {
    breakEvenMonths,
    expectedMonths,
    monthlyCost: money(monthlyCost),
    annualCost: money(annual),
    cheaperPlan: monthlyCost < annual ? 'monthly' : monthlyCost > annual ? 'annual' : 'equal'
  };
}

function main(argv: string[]) {
  if (argv.length === 1 && argv[0] === '--help') {
    console.log(help);
    return;
  }
  if (argv.length !== 2 || argv[0] !== '--input' || !argv[1] || argv[1].startsWith('--')) {
    throw new Error(help);
  }
  const result = compare(JSON.parse(readFileSync(argv[1] === '-' ? 0 : argv[1], 'utf8')));
  console.log(JSON.stringify(result, null, 2));
}

try {
  main(process.argv.slice(2));
} catch (err) {
  console.error(err instanceof Error ? err.message : 'Invalid input');
  process.exitCode = 1;
}
