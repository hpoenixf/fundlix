import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

function cents(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${field} must be a nonnegative safe integer`);
  }
  return value;
}

try {
  const { values } = parseArgs({ options: { input: { type: 'string' } } });
  if (!values.input) throw new Error('Expected --input FILE|-');
  const data = JSON.parse(readFileSync(values.input === '-' ? 0 : values.input, 'utf8'));
  const annual = cents(data?.annualDeductibleCents, 'annualDeductibleCents');
  const credited = cents(data?.creditedCents, 'creditedCents');

  // Only count the supplied credit. This balance says nothing about coverage.
  console.log(JSON.stringify({ remainingCents: Math.max(0, annual - credited) }));
} catch (error) {
  console.error(error instanceof SyntaxError ? 'Invalid JSON' : (error as Error).message);
  process.exitCode = 1;
}
