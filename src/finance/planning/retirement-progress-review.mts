import { reviewRetirementAttribution } from '../../household/retirement-attribution.mts';
import { reviewRetirementContributions } from './retirement-contributions-review.mts';
import { budget, plan } from './budget.mts';

type Obj = Record<string, unknown>;
const fail = (code: string): never => {
  throw Error(code);
};
function strict(raw: unknown, keys: string[]): Obj {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).some((k) => !keys.includes(k))
  )
    return fail('RETIREMENT_PROGRESS_INPUT');
  return raw as Obj;
}
function yuanToCents(v: unknown) {
  if (typeof v !== 'string' || !/^(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/.test(v))
    return fail('RETIREMENT_PROGRESS_AMOUNT');
  const [whole, fraction = ''] = v.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}
function yuanFromCents(v: string | null) {
  if (v === null) return null;
  const n = BigInt(v);
  return (n / 100n).toString() + '.' + (n % 100n).toString().padStart(2, '0');
}
function month(v: unknown) {
  if (typeof v !== 'string' || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(v) || v.startsWith('0000'))
    return fail('RETIREMENT_PROGRESS_PERIOD');
  return Number(v.slice(0, 4)) * 12 + Number(v.slice(5, 7)) - 1;
}
function monthEnd(v: string) {
  const d = new Date(v + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  if (d.getUTCDate() !== 1) return fail('RETIREMENT_PROGRESS_PERIOD');
  return month(v.slice(0, 7));
}
const unknownCash = (reason: string) => ({
  status: 'unknown' as const,
  reason,
  firstShortfall: null,
  checkedMonths: 0
});

export function reviewRetirementProgress(raw: unknown) {
  const i = strict(raw, ['schemaVersion', 'attribution', 'contributions', 'cashBudget']);
  if (i.schemaVersion !== 'retirement-progress@1') return fail('RETIREMENT_PROGRESS_CONTRACT');
  const attribution = reviewRetirementAttribution(i.attribution);
  const p = strict(i.contributions, [
    'planStartMonth',
    'planMonths',
    'openingPrincipal',
    'plannedMonthlySaving',
    'requiredPrincipal',
    'budget'
  ]);
  const earliest = month(p.planStartMonth);
  const from = monthEnd(attribution.openingAsOf);
  const through = monthEnd(attribution.closingAsOf);
  if (
    typeof p.planMonths !== 'number' ||
    !Number.isInteger(p.planMonths) ||
    p.planMonths < 1 ||
    p.planMonths > 1500 ||
    from < earliest ||
    through > earliest + p.planMonths ||
    from >= through
  )
    return fail('RETIREMENT_PROGRESS_PERIOD');
  const initial = yuanToCents(p.openingPrincipal),
    monthly = yuanToCents(p.plannedMonthlySaving);
  const aPlan = strict((i.attribution as Obj).plan, [
    'openingCents',
    'contributionCents',
    'source'
  ]);
  if (
    aPlan.openingCents !== (initial + monthly * BigInt(from - earliest)).toString() ||
    aPlan.contributionCents !== (monthly * BigInt(through - from)).toString()
  )
    return fail('RETIREMENT_PROGRESS_PLAN_MISMATCH');

  // The confirmed closing balance is the only source of actual principal.
  const contributions = reviewRetirementContributions({
    ...p,
    schemaVersion: 'retirement-contributions-review@1',
    currency: 'CNY',
    annualNetReturnBps: 0,
    annualInflationBps: 0,
    reviewMonth: attribution.closingAsOf.slice(0, 7),
    actualPrincipal: yuanFromCents(attribution.actualClosingCents)
  });

  function cash() {
    if (i.cashBudget == null)
      return {
        originalPlan: unknownCash('missing-budget'),
        retirementNeed: unknownCash('missing-budget')
      };
    const b = strict(i.cashBudget, ['targetId', 'coverageSource', 'savingEventId', 'plan']);
    if (b.targetId !== attribution.targetId) return fail('RETIREMENT_PROGRESS_BUDGET_SCOPE');
    if (b.coverageSource == null || b.savingEventId == null)
      return {
        originalPlan: unknownCash('missing-budget-evidence'),
        retirementNeed: unknownCash('missing-budget-evidence')
      };
    if (
      typeof b.coverageSource !== 'string' ||
      !b.coverageSource.trim() ||
      b.coverageSource.length > 120 ||
      typeof b.savingEventId !== 'string'
    )
      return fail('RETIREMENT_PROGRESS_BUDGET_SCOPE');
    const coverageSource = b.coverageSource;
    const baseline = plan.parse(b.plan);
    const checkedMonths = Math.min(12, contributions.remainingMonths);
    if (baseline.asOf !== attribution.closingAsOf) return fail('RETIREMENT_PROGRESS_BUDGET_PERIOD');
    if (!checkedMonths)
      return {
        originalPlan: unknownCash('at-deadline'),
        retirementNeed: unknownCash('at-deadline')
      };
    if (attribution.actualClosingCents === null)
      return {
        originalPlan: unknownCash('missing-principal'),
        retirementNeed: unknownCash('missing-principal')
      };
    const matches = baseline.events.filter((e) => e.id === b.savingEventId);
    if (matches.length !== 1) return fail('RETIREMENT_PROGRESS_BUDGET_SCOPE');
    const event = matches[0];
    if (
      event.kind !== 'saving' ||
      event.includedIn ||
      event.status === 'unconfirmed' ||
      event.start !== 1 ||
      event.end !== checkedMonths ||
      BigInt(event.cents) !== monthly
    )
      return fail('RETIREMENT_PROGRESS_BUDGET_SAVING_MISMATCH');
    function one(minimum: string | null) {
      if (minimum === null) return unknownCash('missing-minimum');
      const amount = BigInt(minimum);
      if (amount > 100000000000n) return unknownCash('outside-budget-contract');
      // Replace the already-accounted saving once, as a hypothetical commitment.
      const changed = budget({
        ...baseline,
        events: baseline.events.map((e) =>
          e === event ? { ...e, cents: Number(amount), status: 'assumed' } : e
        )
      });
      const opening = yuanToCents(changed.result.openingShortfall);
      const first = changed.months.slice(0, checkedMonths).findIndex((m) => m.shortfallCents > 0);
      const firstShortfall =
        opening > 0n
          ? { month: 0, date: baseline.asOf, shortfallCents: opening.toString() }
          : first < 0
            ? null
            : {
                month: first + 1,
                date: changed.months[first].date,
                shortfallCents: String(changed.months[first].shortfallCents)
              };
      return {
        status:
          firstShortfall === null ? ('within-checked-horizon' as const) : ('shortfall' as const),
        reason: null,
        firstShortfall,
        checkedMonths,
        beyondHorizon:
          contributions.remainingMonths > checkedMonths ? 'unverified' : 'not-applicable',
        basis: 'declared-budget-scenario' as const,
        coverageSource,
        savingEventId: event.id,
        ignoredEventIds: changed.ignored
      };
    }
    return {
      originalPlan: one(contributions.originalPlan.minimumMonthlySavingCents),
      retirementNeed: one(contributions.retirementNeed.minimumMonthlySavingCents)
    };
  }
  return {
    schemaVersion: 'retirement-progress-result@1',
    currency: 'CNY',
    unit: 'cents',
    targetId: attribution.targetId,
    attribution,
    contributions,
    cashFloor: cash()
  };
}
