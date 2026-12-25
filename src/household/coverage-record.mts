import { z } from 'zod';
import { digest } from '../portfolio-ledger/model.mts';
import { premiumDates } from '../finance/planning/premium-dates.mts';
import { householdError } from './history.mts';

const date = z.iso.date().refine((s) => s >= '1900-01-01' && s <= '2300-12-31');
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const policyInput = z
  .strictObject({
    type: z.enum(['医疗险', '重疾险', '意外险', '寿险', '年金险', '其他']),
    insured: z.enum(['本人', '家人 A', '家人 B', '家人 C', '家人 D']),
    currency: z.literal('CNY'),
    premiumCents: z.int().positive().max(100_000_000_000),
    frequency: z.enum(['monthly', 'quarterly', 'annual', 'once']),
    payFrom: date,
    payThrough: date,
    coverFrom: date,
    coverThrough: date.nullable(),
    renewalReview: date.nullable()
  })
  .superRefine((p, ctx) => {
    if (
      p.payFrom > p.payThrough ||
      (p.coverThrough && p.coverFrom > p.coverThrough) ||
      (p.frequency === 'once' && p.payFrom !== p.payThrough)
    )
      ctx.addIssue({ code: 'custom', message: '请核对缴费期及保障期。' });
  });
export const policySave = z.strictObject({
  action: z.literal('policy-save'),
  id: z.uuid(),
  previous: hash.nullable(),
  input: policyInput
});
export const policyArchive = z.strictObject({
  action: z.literal('policy-archive'),
  id: z.uuid(),
  previous: hash,
  confirm: z.literal(true)
});
export type Coverage = z.infer<typeof policyInput>;
export type PolicyEvent = {
  kind: 'policy';
  id: string;
  previous: string | null;
  revision: string;
  archived: boolean;
  input: Coverage;
};
export type PolicyView = Pick<PolicyEvent, 'id' | 'revision' | 'archived' | 'input'> & {
  nextPremium: string | null;
  sharePreview: string;
  yearPremiumCents: number;
  paymentPeriods: number;
  scheduledEndPassed: boolean;
};
export const latestPolicies = (history: PolicyEvent[]) => new Map(history.map((r) => [r.id, r]));
const periods = { monthly: '月缴', quarterly: '季缴', annual: '年缴', once: '趸缴' };
export function policyView(r: PolicyEvent, today: string): PolicyView {
  const p = r.input;
  // Share only selected public categories. No IDs, dates, amounts, family aliases or uploaded documents.
  const sharePreview = [
    '家庭保障摘要（已脱敏）',
    p.type + ' · ' + periods[p.frequency],
    '不含被保人、金额、保单号或具体日期；仅供核对，不是保单凭证。'
  ].join('\n');
  const dates = premiumDates(p.payFrom, p.payThrough, p.frequency);
  return {
    id: r.id,
    revision: r.revision,
    archived: r.archived,
    input: p,
    nextPremium: r.archived ? null : (dates.find((d) => d >= today) ?? null),
    yearPremiumCents:
      dates.filter((d) => d.slice(0, 4) === today.slice(0, 4)).length * p.premiumCents,
    paymentPeriods: dates.length,
    scheduledEndPassed: !dates.some((d) => d >= today),
    sharePreview
  };
}
export function changePolicy(
  body: z.infer<typeof policySave> | z.infer<typeof policyArchive>,
  prior: PolicyEvent | undefined,
  isVisible: (v: string) => boolean
): PolicyEvent {
  if (prior && !isVisible(prior.revision)) throw householdError('REVOKED', 'Revoked');
  if (
    (prior?.revision ?? null) !== body.previous ||
    prior?.archived ||
    (body.action === 'policy-archive' && !prior)
  )
    throw householdError('CONFLICT', 'Stale policy');
  const input = body.action === 'policy-save' ? body.input : prior!.input;
  premiumDates(input.payFrom, input.payThrough, input.frequency);
  const value = {
    kind: 'policy' as const,
    id: body.id,
    previous: body.previous,
    archived: body.action === 'policy-archive',
    input
  };
  return { ...value, revision: digest(value) };
}

export function policyMatrix(records: PolicyView[], today: string) {
  const active = records.filter((p) => !p.archived);
  const rows = [...new Set(active.map((p) => p.input.insured))].sort().map((member) => {
    const policies = active.filter((p) => p.input.insured === member);
    const categories = policyInput.shape.type.options.map((type) => ({
      type,
      count: policies.filter((p) => p.input.type === type).length
    }));
    const sum = policies.reduce((n, p) => n + p.yearPremiumCents, 0);
    return {
      member,
      categories,
      count: policies.length,
      yearPremiumCents: Number.isSafeInteger(sum) ? sum : null
    };
  });
  const total = rows.reduce((v, r) => v + (r.yearPremiumCents ?? 0), 0);
  // Summary is whitelisted aggregate only; no member mapping, amount or dates.
  const counts = policyInput.shape.type.options.map((type) => ({
    type,
    count: active.filter((p) => p.input.type === type).length
  }));
  return {
    year: today.slice(0, 4),
    rows,
    totalYearPremiumCents:
      active.length && rows.every((r) => r.yearPremiumCents !== null) && Number.isSafeInteger(total)
        ? total
        : null,
    sharePreview: [
      '家庭保障摘要（已脱敏）',
      ...counts.filter((r) => r.count > 0).map((r) => r.type + ' ' + r.count + ' 份'),
      '仅显示在册保单类别及份数，不判断实际理赔或保障是否充分。'
    ].join('\n')
  };
}
