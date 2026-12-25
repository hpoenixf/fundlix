import { z } from 'zod';
import {
  digest,
  portfolioValueCoverageComplete,
  type PortfolioVersion
} from '../portfolio-ledger/model.mts';
import type { Facts } from './facts.mts';
import { householdError } from './history.mts';

export const fundGroups = ['活钱', '稳健', '长期', '未分类'] as const;
export const fundMembers = ['未标记', '本人', '家人 A', '家人 B', '家人 C', '家人 D'] as const;
type FundGroup = (typeof fundGroups)[number];
type FundMember = (typeof fundMembers)[number];
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const fundAssignmentRequest = z.strictObject({
  action: z.literal('assign-fund'),
  snapshot: hash,
  key: hash,
  previous: hash.nullable(),
  group: z.enum(fundGroups),
  member: z.enum(fundMembers)
});
export type FundAssignment = {
  kind: 'fund-assignment';
  key: string;
  revision: string;
  group: FundGroup;
  member: FundMember;
};
type Entry = {
  key: string;
  label: string;
  source: 'cash' | 'portfolio';
  asOf: string;
  cents: number | null;
};
export function fundsBoard(
  input: Facts | null,
  head: string | null,
  portfolio: PortfolioVersion | null,
  assignments: FundAssignment[],
  isVisible: (v: string) => boolean
) {
  const items: Entry[] = [];
  const manual = input?.balances.filter((row) => row.kind === 'cash') ?? [];
  // Existing overview treats a manual balance ID equal to any imported account as an overlap.
  // Exclude both sides on such conflicts rather than attributing the same funds twice.
  const overlap = manual
    .filter((row) => portfolio?.input.accounts.some((a) => a.accountId === row.id))
    .map((r) => r.id);
  const excluded = new Set(overlap);
  for (const row of manual)
    if (!excluded.has(row.id))
      items.push({
        key: digest(['manual-cash', row.id]),
        label: row.id === 'manual-outside-cash' ? '账外现金' : '现金 · ' + row.id,
        source: 'cash',
        asOf: input!.asOf,
        cents: row.cents
      });
  for (const a of portfolio?.input.accounts ?? [])
    if (!excluded.has(a.accountId))
      for (const p of a.positions)
        items.push({
          key: digest(['portfolio', a.accountId, p.fundCode]),
          label: a.accountId + ' / ' + p.fundCode,
          source: 'portfolio',
          asOf: portfolio!.input.asOf,
          cents: p.valueCents
        });
  const latest = new Map(assignments.map((a) => [a.key, a]));
  const assets = items.map((row) => {
    const stored = latest.get(row.key),
      a = stored && isVisible(stored.revision) ? stored : null;
    return {
      ...row,
      group: a?.group ?? ('未分类' as FundGroup),
      member: a?.member ?? ('未标记' as FundMember),
      revision: a?.revision ?? null
    };
  });
  // Source-scoped and stable: reclassifying one holding does not stale an unrelated holding.
  const snapshot = digest([
    'funds-board',
    head,
    portfolio?.versionId ?? null,
    items.map((i) => [i.key, i.asOf, i.cents])
  ]);
  const dates = [...new Set(assets.map((a) => a.asOf))];
  const totals = (member: FundMember | null) =>
    fundGroups.map((group) => {
      const rows = assets.filter((a) => a.group === group && (!member || a.member === member));
      const known = rows.filter((r) => r.cents !== null);
      const sum = known.reduce((v, a) => v + a.cents!, 0);
      return {
        group,
        knownCents: known.length && Number.isSafeInteger(sum) ? sum : null,
        count: rows.length,
        missing: rows.length - known.length
      };
    });
  return {
    snapshot,
    assets,
    overlap,
    dates,
    manualAsOf: input?.asOf ?? null,
    portfolioAsOf: portfolio?.input.asOf ?? null,
    partial:
      !input?.complete ||
      !portfolio ||
      !portfolioValueCoverageComplete(portfolio.input) ||
      !!input.uncovered.length ||
      overlap.length > 0 ||
      dates.length !== 1 ||
      assets.some((a) => a.cents === null),
    groupTotals: totals(null),
    byMember: fundMembers.map((member) => ({ member, totals: totals(member) }))
  };
}
export type FundsBoard = ReturnType<typeof fundsBoard>;
export function assignFund(
  body: z.infer<typeof fundAssignmentRequest>,
  board: FundsBoard
): FundAssignment {
  const row = board.assets.find((a) => a.key === body.key);
  if (board.snapshot !== body.snapshot || !row || row.revision !== body.previous)
    throw householdError('CONFLICT', 'Stale fund selection');
  const value = {
    kind: 'fund-assignment' as const,
    key: body.key,
    group: body.group,
    member: body.member
  };
  return { ...value, revision: digest({ ...value, previous: body.previous }) };
}
