import { readFileSync } from 'node:fs';
import { projectRetirementGap } from './retirement-gap.mts';
import { reviewRetirementContributions } from './retirement-contributions-review.mts';
import { syntheticRetirementExample } from './retirement-example.mts';

const help =
  'Usage: node src/finance/planning/retirement-gap-cli.mts --example [--pause-first-year]\n' +
  '       node src/finance/planning/retirement-gap-cli.mts --input FILE|-\n' +
  '       node src/finance/planning/retirement-gap-cli.mts --review-example\n' +
  '       node src/finance/planning/retirement-gap-cli.mts --review-input FILE|-\n' +
  '       node src/finance/planning/retirement-gap-cli.mts --progress-input FILE|-';
const args = process.argv.slice(2);
try {
  if (args.length === 1 && args[0] === '--help') console.log(help);
  else if (
    args[0] === '--example' &&
    (args.length === 1 || (args.length === 2 && args[1] === '--pause-first-year'))
  ) {
    console.log(
      JSON.stringify(
        {
          mode: 'synthetic',
          ...projectRetirementGap(syntheticRetirementExample(args.length === 2).input)
        },
        null,
        2
      )
    );
  } else if (args.length === 1 && args[0] === '--review-example') {
    const review = reviewRetirementContributions({
      schemaVersion: 'retirement-contributions-review@1',
      currency: 'CNY',
      annualNetReturnBps: 0,
      annualInflationBps: 0,
      planStartMonth: '2026-01',
      reviewMonth: '2027-01',
      planMonths: 120,
      openingPrincipal: '180000',
      plannedMonthlySaving: '3000',
      requiredPrincipal: '780000',
      actualPrincipal: '180000',
      budget: { kind: 'total', monthlyAmount: '4000' }
    });
    console.log(JSON.stringify({ mode: 'synthetic-review', ...review }, null, 2));
  } else if (args.length === 2 && args[0] === '--progress-input') {
    const { reviewRetirementProgress } = await import('./retirement-progress-review.mts');
    const input = JSON.parse(readFileSync(args[1] === '-' ? 0 : args[1], 'utf8'));
    const progress = reviewRetirementProgress(input);
    console.log(JSON.stringify({ mode: 'manual-progress-review', ...progress }, null, 2));
  } else if (args.length === 2 && args[0] === '--review-input') {
    const input = JSON.parse(readFileSync(args[1] === '-' ? 0 : args[1], 'utf8'));
    const review = reviewRetirementContributions(input);
    console.log(JSON.stringify({ mode: 'manual-review', ...review }, null, 2));
  } else if (args.length === 2 && args[0] === '--input') {
    const input = JSON.parse(readFileSync(args[1] === '-' ? 0 : args[1], 'utf8'));
    console.log(
      JSON.stringify({ mode: 'manual-scenario', ...projectRetirementGap(input) }, null, 2)
    );
  } else {
    console.error(help);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(
    error instanceof Error && /^RETIREMENT_[A-Z_]+$/.test(error.message)
      ? error.message
      : 'RETIREMENT_INVALID_INPUT'
  );
  process.exitCode = 1;
}
