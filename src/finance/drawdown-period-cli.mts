import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

type Mark = { month: string; value: number; index: number };

// Use the decimal representation of each parsed mark, including scientific notation.
function decimal(value: number) {
  const [mantissa, exponent] = value.toExponential().split('e');
  const digits = mantissa.replace('.', '');
  return { units: BigInt(digits), power: Number(exponent) - digits.length + 1 };
}

function decline(peak: number, trough: number) {
  const high = decimal(peak);
  const low = decimal(trough);
  const power = Math.min(high.power, low.power);
  const base = high.units * 10n ** BigInt(high.power - power);
  const loss = base - low.units * 10n ** BigInt(low.power - power);
  return { loss, base };
}

function drawdown(marks: unknown) {
  if (!Array.isArray(marks)) throw new Error('Expected monthly marks');
  const observed: Mark[] = [];
  let previous = -1;
  for (const mark of marks) {
    const { month, value } = mark ?? {};
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new Error('Expected a YYYY-MM month');
    }
    const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5));
    if (index <= previous) throw new Error('Months must be strictly increasing');
    previous = index;
    if (value === null) continue;
    if (!Number.isFinite(value) || value < 0)
      throw new Error('Expected a nonnegative value or null');
    observed.push({ month, value, index });
  }
  if (!observed.length) throw new Error('No observed marks');

  let high = observed[0];
  let worst: { peak: Mark; trough: Mark; loss: bigint; base: bigint } | undefined;
  for (const mark of observed) {
    if (mark.value >= high.value) {
      high = mark;
      continue;
    }
    const { loss, base } = decline(high.value, mark.value);
    // Compare fractions before rounding so an exact tie keeps the earlier period.
    if (!worst || loss * worst.base > worst.loss * base) {
      worst = { peak: high, trough: mark, loss, base };
    }
  }
  if (!worst) {
    return {
      maxDrawdownPct: 0,
      peak: null,
      trough: null,
      firstRecovery: null,
      recovery: 'no-drawdown'
    };
  }

  const { peak, trough, loss, base } = worst;
  // Divide before converting to Number so very different exponents cannot overflow.
  const maxDrawdownPct = Number(`${(loss * 100n * 10n ** 32n) / base}e-32`);
  const period = { maxDrawdownPct, peak: peak.month, trough: trough.month };
  // A missing month could hide an earlier recovery, even before the observed trough.
  let expected = peak.index + 1;
  for (const mark of observed) {
    if (mark.index <= peak.index) continue;
    if (mark.index !== expected) return { ...period, firstRecovery: null, recovery: 'gap' };
    if (mark.value >= peak.value) {
      return { ...period, firstRecovery: mark.month, recovery: 'recovered' };
    }
    expected++;
  }
  return { ...period, firstRecovery: null, recovery: previous >= expected ? 'gap' : 'open' };
}

try {
  const { values } = parseArgs({ options: { input: { type: 'string' } } });
  if (!values.input) throw new Error('Expected --input FILE|-');
  const input = JSON.parse(readFileSync(values.input === '-' ? 0 : values.input, 'utf8'));
  console.log(JSON.stringify(drawdown(input?.marks)));
} catch (error) {
  console.error(error instanceof SyntaxError ? 'Invalid JSON' : (error as Error).message);
  process.exitCode = 1;
}
