import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

type Observation = { amount: number; index: number; series: string; base: string };

function compare(earlier: Observation, later: Observation) {
  for (const point of [earlier, later]) {
    if (!Number.isFinite(point?.amount)) throw new Error('Expected a finite amount');
    if (!Number.isFinite(point.index) || point.index <= 0) {
      throw new Error('Each period needs a positive index');
    }
    for (const key of ['series', 'base'] as const) {
      if (typeof point[key] !== 'string' || !point[key].trim()) {
        throw new Error(`Missing index ${key}`);
      }
    }
  }
  if (earlier.series !== later.series || earlier.base !== later.base) {
    throw new Error('Both indices must use the same series and base');
  }

  // Express both amounts in earlier-period units, regardless of the index base year.
  const laterInEarlierUnits = later.amount * (earlier.index / later.index);
  if (!Number.isFinite(laterInEarlierUnits) || (later.amount !== 0 && laterInEarlierUnits === 0)) {
    throw new Error('Converted amount outside numeric range');
  }
  return { earlierAmount: earlier.amount, laterInEarlierUnits };
}

try {
  const { values } = parseArgs({ options: { input: { type: 'string' } } });
  if (!values.input) throw new Error('Expected --input FILE|-');
  const data = JSON.parse(readFileSync(values.input === '-' ? 0 : values.input, 'utf8'));
  console.log(JSON.stringify(compare(data?.earlier, data?.later)));
} catch (error) {
  console.error(error instanceof SyntaxError ? 'Invalid JSON' : (error as Error).message);
  process.exitCode = 1;
}
