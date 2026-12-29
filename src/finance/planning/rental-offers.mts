import { z } from 'zod';
import { roundRatio } from '../../portfolio-ledger/model.mts';
import { cents, id } from './budget.mts';

// Even at the shared cents ceiling, 1,200 rents plus fees fit in a safe integer.
const offer = z
  .strictObject({
    id,
    currency: z.literal('CNY'),
    termMonths: z.int().min(1).max(1200),
    rentByMonthCents: z.array(cents),
    rentPaymentTiming: z.enum(['month-start', 'month-end']),
    refundableDepositCents: cents,
    nonRefundableUpfrontFeesCents: cents
  })
  .refine((o) => o.rentByMonthCents.length === o.termMonths, 'Expected one rent per month');

const scenario = z
  .strictObject({ offers: z.tuple([offer, offer]) })
  .refine(({ offers: [a, b] }) => a.id !== b.id, 'Expected distinct offer IDs')
  .refine(({ offers: [a, b] }) => a.termMonths === b.termMonths, 'Expected equal lease terms');

function summarize(o: z.infer<typeof offer>) {
  const totalRentCents = o.rentByMonthCents.reduce((sum, rent) => sum + rent, 0);
  const totalNonRefundableCostCents = totalRentCents + o.nonRefundableUpfrontFeesCents;
  const rentDueAtMoveInCents = o.rentPaymentTiming === 'month-start' ? o.rentByMonthCents[0] : 0;
  return {
    id: o.id,
    rentPaymentTiming: o.rentPaymentTiming,
    rentDueAtMoveInCents,
    totalRentCents,
    refundableDepositCents: o.refundableDepositCents,
    nonRefundableUpfrontFeesCents: o.nonRefundableUpfrontFeesCents,
    totalNonRefundableCostCents,
    initialCashCents:
      rentDueAtMoveInCents + o.refundableDepositCents + o.nonRefundableUpfrontFeesCents,
    effectiveMonthlyCostCents: roundRatio(BigInt(totalNonRefundableCostCents), BigInt(o.termMonths))
  };
}

export function compareRentalOffers(raw: unknown) {
  const { offers } = scenario.parse(raw);
  const [a, b] = offers.map(summarize);
  function compare(key: 'totalNonRefundableCostCents' | 'initialCashCents') {
    const difference = a[key] - b[key];
    return {
      lowerOfferId: difference === 0 ? null : difference < 0 ? a.id : b.id,
      differenceCents: Math.abs(difference)
    };
  }
  return {
    currency: offers[0].currency,
    termMonths: offers[0].termMonths,
    depositAssumption:
      'Costs assume a full deposit refund after the lease. A refund is not guaranteed.',
    effectiveMonthlyCostRounding: 'nearest cent, half up',
    offers: [a, b],
    comparison: {
      totalNonRefundableCost: compare('totalNonRefundableCostCents'),
      initialCash: compare('initialCashCents')
    }
  };
}
