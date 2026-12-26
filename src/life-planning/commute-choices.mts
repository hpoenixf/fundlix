import { z } from 'zod';

const count = z.int().nonnegative();
const option = z.strictObject({
  id: z.string().trim().min(1),
  roundTripMinutes: count,
  dailyCostCents: count,
  monthlyFixedCents: count
});
const scenario = z.strictObject({
  month: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/),
  onsiteDays: count,
  options: z.tuple([option, option])
});

export function compareCommutes(raw: unknown) {
  const { month, onsiteDays, options } = scenario.parse(raw);
  const end = new Date(month + '-01T00:00:00Z');
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  if (onsiteDays > end.getUTCDate()) throw new Error('Too many onsite days for this month');
  if (options[0].id === options[1].id) throw new Error('Expected distinct option IDs');

  const totals = options.map(({ id, roundTripMinutes, dailyCostCents, monthlyFixedCents }) => ({
    id,
    monthlyMinutes: count.parse(roundTripMinutes * onsiteDays),
    monthlyCostCents: count.parse(dailyCostCents * onsiteDays + monthlyFixedCents)
  }));
  const [first, second] = totals;
  const minutes = second.monthlyMinutes - first.monthlyMinutes;
  const costCents = second.monthlyCostCents - first.monthlyCostCents;
  let comparison = 'trade-off';
  let dominantId = null;
  if (minutes === 0 && costCents === 0) {
    comparison = 'tie';
  } else if (minutes <= 0 && costCents <= 0) {
    comparison = 'dominant';
    dominantId = second.id;
  } else if (minutes >= 0 && costCents >= 0) {
    comparison = 'dominant';
    dominantId = first.id;
  }
  return {
    month,
    onsiteDays,
    currency: 'CNY',
    options: totals,
    comparison,
    dominantId,
    secondMinusFirst: { minutes, costCents }
  };
}
