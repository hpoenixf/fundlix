import { z } from 'zod';
import { cents, id } from './budget.mts';

// The list limit and the `cents` ceiling keep every total below Number.MAX_SAFE_INTEGER.
const date = z.iso.date();
const deposit = z.strictObject({ id, maturityDate: date, proceedsCents: cents });
const bill = z.strictObject({ id, dueDate: date, amountCents: cents });
const fields = z
  .strictObject({
    schemaVersion: z.literal('deposit-maturity@1'),
    currency: z.literal('CNY'),
    openingCashCents: cents,
    deposits: z.array(deposit).max(1000),
    bills: z.array(bill).max(1000)
  })
  .refine((x) => {
    const ids = [...x.deposits, ...x.bills].map((entry) => entry.id);
    return new Set(ids).size === ids.length;
  }, 'DUPLICATE_ID');

const total = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);

export function depositMaturity(raw: unknown) {
  const input = fields.parse(raw);
  const dates = [
    ...new Set([
      ...input.deposits.map((entry) => entry.maturityDate),
      ...input.bills.map((entry) => entry.dueDate)
    ])
  ].sort();
  let available = input.openingCashCents;
  let outstanding = 0;
  const calendar = [];
  for (const day of dates) {
    const bills = input.bills.filter((entry) => entry.dueDate === day);
    const deposits = input.deposits.filter((entry) => entry.maturityDate === day);
    // Bills come first: a date alone does not show that proceeds arrive before a payment.
    const due = total(bills.map((entry) => entry.amountCents));
    const paid = Math.min(available, due);
    const shortfall = due - paid;
    available -= paid;
    outstanding += shortfall;
    // Proceeds then clear anything still unpaid. The recorded shortfall stays as it was.
    const matured = total(deposits.map((entry) => entry.proceedsCents));
    available += matured;
    const overduePaid = Math.min(available, outstanding);
    available -= overduePaid;
    outstanding -= overduePaid;
    calendar.push({
      date: day,
      billIds: bills.map((entry) => entry.id).sort(),
      depositIds: deposits.map((entry) => entry.id).sort(),
      billsDueCents: due,
      shortfallCents: shortfall,
      maturedCents: matured,
      overduePaidCents: overduePaid,
      availableCents: available,
      outstandingCents: outstanding
    });
  }
  return {
    schemaVersion: 'deposit-maturity-result@1',
    currency: input.currency,
    openingCashCents: input.openingCashCents,
    calendar
  };
}
