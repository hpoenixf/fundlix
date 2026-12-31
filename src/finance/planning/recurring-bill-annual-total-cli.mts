import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { isIntegerToken } from '../../core/json-integer.mts';

function integer(
  value: unknown,
  source: string | undefined,
  field: string,
  minimum: number
): number {
  if (
    typeof value !== 'number' ||
    source === undefined ||
    !isIntegerToken(source) ||
    !Number.isSafeInteger(value) ||
    value < minimum
  ) {
    throw new Error(`${field} must be a safe integer of at least ${minimum}`);
  }
  return value;
}

try {
  const { values } = parseArgs({ options: { input: { type: 'string' } } });
  if (!values.input) throw new Error('Expected --input FILE|-');
  // Keyed by the holder object so a nested field cannot stand in for a top-level one.
  const sources = new WeakMap<object, Map<string, string>>();
  const data = JSON.parse(
    readFileSync(values.input === '-' ? 0 : values.input, 'utf8'),
    // The reviver source argument is not in the ES2024 lib types yet.
    function (this: unknown, key: string, value: unknown, context: { source?: string }) {
      if (
        typeof value === 'number' &&
        context.source !== undefined &&
        this !== null &&
        typeof this === 'object'
      ) {
        let fields = sources.get(this);
        if (!fields) {
          fields = new Map();
          sources.set(this, fields);
        }
        fields.set(key, context.source);
      }
      return value;
    } as (key: string, value: unknown) => unknown
  );
  const topLevel = data !== null && typeof data === 'object' ? sources.get(data) : undefined;
  const paymentCents = integer(
    data?.paymentCents,
    topLevel?.get('paymentCents'),
    'paymentCents',
    0
  );
  const paymentsPerYear = integer(
    data?.paymentsPerYear,
    topLevel?.get('paymentsPerYear'),
    'paymentsPerYear',
    1
  );

  // Only multiply the supplied count. This total does not predict future payments.
  const annualTotal = BigInt(paymentCents) * BigInt(paymentsPerYear);
  if (annualTotal > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('annualTotalCents would exceed the safe integer range');
  }
  console.log(
    JSON.stringify({ paymentCents, paymentsPerYear, annualTotalCents: Number(annualTotal) })
  );
} catch (error) {
  console.error(error instanceof SyntaxError ? 'Invalid JSON' : (error as Error).message);
  process.exitCode = 1;
}
