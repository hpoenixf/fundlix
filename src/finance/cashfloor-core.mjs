// @ts-check
// Shared, dependency-free month-end CNY ledger for the CLI and static browser trial.
export const CASH_FLOOR_MONTHS = 12;

/** @param {unknown} value @param {string} name */
export function cents(value, name, signed = false) {
  if (typeof value !== 'string' || !/^-?(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(value)) {
    throw new Error(name + ' must be a decimal CNY amount as a string, at most two decimal places');
  }
  if (!signed && value.startsWith('-')) throw new Error(name + ' must be nonnegative');
  const [whole, decimal = ''] = value.replace(/^-/, '').split('.');
  const n = BigInt(whole) * 100n + BigInt(decimal.padEnd(2, '0'));
  return value.startsWith('-') ? -n : n;
}
/** @param {bigint} n */
export function money(n) {
  const a = n < 0n ? -n : n;
  return (n < 0n ? '-' : '') + String(a / 100n) + '.' + String(a % 100n).padStart(2, '0');
}
/**
 * @template {{month:number|'monthly',status:string,amount:bigint}} T
 * @param {bigint} opening
 * @param {readonly T[]} events
 */
export function projectMonthlyBalances(opening, events) {
  let cash = opening;
  return Array.from({ length: CASH_FLOOR_MONTHS }, (_, i) => {
    const month = i + 1;
    const active = events.filter(
      (e) => e.status !== 'unconfirmed' && (e.month === 'monthly' || e.month === month)
    );
    for (const e of active) cash += e.amount;
    return { month, cash, active };
  });
}
