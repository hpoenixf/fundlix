// JSON.parse rounds 9007199254740990.1 to a safe integer before validation,
// so check the original number token, not only the parsed value.
export function isIntegerToken(source: string): boolean {
  const match = /^-?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(source);
  if (!match) return false;
  const digits = match[1] + (match[2] ?? '');
  const scale = Number(match[3] ?? 0) - (match[2]?.length ?? 0);
  if (scale >= 0) return true;
  const fractionDigits = -scale;
  return fractionDigits < digits.length
    ? /^0+$/.test(digits.slice(-fractionDigits))
    : /^0+$/.test(digits);
}

// The strict calculators accept only integer-valued numeric fields. A CLI
// with deliberately ignored metadata may instead select its root amount keys.
export function parseIntegerJson(source: string, rootFields?: readonly string[]): unknown {
  const invalid = new WeakMap<object, Set<string>>();
  const data: unknown = JSON.parse(source, function (
    this: object,
    key: string,
    value: unknown,
    context: { source?: string }
  ) {
    if (typeof value !== 'number') return value;
    if (
      context?.source !== undefined &&
      isIntegerToken(context.source) &&
      Number.isSafeInteger(value)
    )
      return value;
    if (!rootFields) throw new Error('Expected a safe integer token');
    let keys = invalid.get(this);
    if (!keys) {
      keys = new Set();
      invalid.set(this, keys);
    }
    keys.add(key);
    return value;
  } as (key: string, value: unknown) => unknown);
  if (rootFields && data !== null && typeof data === 'object') {
    const keys = invalid.get(data);
    for (const field of rootFields) {
      if (keys?.has(field)) throw new Error(`${field} must be a nonnegative safe integer`);
    }
  }
  return data;
}
