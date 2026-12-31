import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { parseIntegerJson } from '../core/json-integer.mts';

// Use the same whole unit (e.g. cents) for every amount.
function amount(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} must be a nonnegative safe integer`);
  }
  return value;
}

function runway(input: Record<string, unknown>) {
  // Locked cash is separate from liquid cash and never funds a month.
  const liquid = amount(input.liquidCash, 'liquidCash');
  const committed = amount(input.committedCash, 'committedCash');
  const availableCash = Math.max(0, liquid - committed);
  const spending = input.monthlyEssentialSpending;
  if (spending == null || spending === 0) {
    return { status: 'unknown', availableCash, wholeMonths: null, remainingCash: null };
  }
  const monthly = amount(spending, 'monthlyEssentialSpending');
  return {
    status: 'known',
    availableCash,
    wholeMonths: Math.floor(availableCash / monthly),
    remainingCash: availableCash % monthly
  };
}

try {
  const { values } = parseArgs({ options: { input: { type: 'string' } } });
  if (!values.input)
    throw new Error('Usage: node src/finance/emergency-runway-cli.mts --input FILE|-');
  const data = readFileSync(values.input === '-' ? 0 : values.input, 'utf8');
  console.log(
    JSON.stringify(
      runway(
        parseIntegerJson(data, [
          'liquidCash',
          'committedCash',
          'monthlyEssentialSpending'
        ]) as Record<string, unknown>
      )
    )
  );
} catch (error) {
  console.error(error instanceof SyntaxError ? 'Invalid JSON' : (error as Error).message);
  process.exitCode = 1;
}
