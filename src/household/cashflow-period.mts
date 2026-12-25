import { monthView, type Facts } from './facts.mts';

const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/;
const periodIndex = (s: string) => Number(s.slice(0, 4)) * 12 + Number(s.slice(5, 7)) - 1;
export const ratio = (saving: number, income: number) => (income > 0 ? saving / income : null);
// One latest authorized version per month; overlapping corrections are never added together.
export function cashflowPeriod(
  from: string,
  through: string,
  getMonth: (month: string) => Facts | null
) {
  const start = periodIndex(from),
    end = periodIndex(through);
  if (!validMonth.test(from) || !validMonth.test(through) || end < start || end - start >= 12)
    throw Error('请选择 1 至 12 个连续月份。');
  const months = [];
  for (let i = start; i <= end; i++) {
    const month =
      String(Math.floor(i / 12)).padStart(4, '0') + '-' + String((i % 12) + 1).padStart(2, '0');
    const record = getMonth(month);
    months.push({ month, view: record ? monthView(record, month) : null });
  }
  const totals = {
    income: 0,
    expense: 0,
    interest: 0,
    principal: 0,
    knownSavingCents: 0,
    afterPrincipalCents: 0,
    internalTransfers: 0
  };
  let complete = true,
    computable = true,
    principalKnown = true;
  const known = { income: true, expense: true, interest: true, principal: true };
  const missingMonths: string[] = [];
  for (const { month, view } of months) {
    if (!view) {
      missingMonths.push(month);
      complete = false;
      computable = false;
      for (const k of Object.keys(known) as (keyof typeof known)[]) known[k] = false;
      continue;
    }
    for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += view[key];
    complete &&= view.complete;
    const actuals = [...view.unmatched, ...view.differences.flatMap((d) => d.actual)];
    for (const k of Object.keys(known) as (keyof typeof known)[]) {
      known[k] &&= view.complete || actuals.some((p) => p.kind === k);
    }
  }
  computable &&= known.income && known.expense && known.interest;
  principalKnown = computable && known.principal;
  return {
    from,
    through,
    ...totals,
    observedMonths: months.length - missingMonths.length,
    complete,
    missingMonths,
    computable,
    known,
    principalKnown,
    savingRate: computable ? ratio(totals.knownSavingCents, totals.income) : null
  };
}
