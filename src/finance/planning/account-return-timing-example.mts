import { accountReturns } from './account-returns.mts';

// A fictional, fixed total-return index. No market data or interpolation.
const observations = [
  { date: '2025-01-01', index: 100 },
  { date: '2025-07-01', index: 110 },
  { date: '2026-01-01', index: 99 }
] as const;
const initialCents = 10_000;
const additionalCents = 10_000;

function valueAt(principalCents: number, fromIndex: number, toIndex: number): number {
  const numerator = principalCents * toIndex;
  if (!Number.isSafeInteger(numerator) || numerator % fromIndex !== 0)
    throw Error('NONEXACT_TIMING_EXAMPLE_CENT');
  return numerator / fromIndex;
}

export function accountDepositTimingExample(movedDate: string = observations[0].date) {
  const [first, middle, last] = observations;
  const moved = observations.find((mark) => mark.date === movedDate);
  if (!moved) throw Error('TIMING_EXAMPLE_DATE_NOT_OBSERVED');

  function replay(depositAt: (typeof observations)[number] | null) {
    const openingDayDeposit = depositAt?.date === first.date;
    const laterDeposit = depositAt !== null && !openingDayDeposit;
    const closingCents =
      valueAt(initialCents, first.index, last.index) +
      (depositAt ? valueAt(additionalCents, depositAt.index, last.index) : 0);
    const cashflows = laterDeposit
      ? [{ date: depositAt.date, direction: 'deposit', cents: additionalCents }]
      : [];
    const marks =
      laterDeposit && depositAt.date !== last.date
        ? [
            {
              date: depositAt.date,
              valueCents: valueAt(initialCents, first.index, depositAt.index)
            }
          ]
        : [];
    const result = accountReturns({
      currency: 'CNY',
      opening: {
        date: first.date,
        valueCents: initialCents + (openingDayDeposit ? additionalCents : 0)
      },
      closing: { date: last.date, valueCents: closingCents },
      cashflows,
      marks
    });
    const totalInvestedCents = initialCents + (depositAt ? additionalCents : 0);
    return {
      depositDate: depositAt?.date ?? null,
      totalInvestedCents,
      closingCents,
      netGainCents: closingCents - totalInvestedCents,
      ...result
    };
  }

  const original = replay(middle);
  const movedDeposit = replay(moved);
  return {
    mode: 'synthetic',
    currency: 'CNY',
    assumptions: {
      index: 'fictional-total-return',
      contributions: 'invested-at-observed-index',
      extraFeesCents: 0,
      externalDistributionsCents: 0
    },
    observations: observations.map((point) => ({ ...point })),
    initialCents,
    additionalCents,
    original,
    movedDeposit,
    noAdditionalDeposit: replay(null),
    closingDifferenceCents: movedDeposit.closingCents - original.closingCents
  };
}
