import {
  fundsBoard,
  assignFund,
  fundAssignmentRequest,
  type FundAssignment
} from './funds-allocation.mts';
import {
  changePolicy,
  latestPolicies,
  policyView,
  policyMatrix,
  policySave,
  policyArchive,
  type PolicyEvent
} from './coverage-record.mts';
import { cashflowPeriod } from './cashflow-period.mts';
import {
  retirementProgressReview,
  prepareRetirementProgressConfirmation,
  readRetirementProgressHistory,
  listRetirementProgressHistory,
  type RetirementProgressRecord
} from './retirement-progress-history.mts';
import { householdError, openHouseholdHistory } from './history.mts';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { withPostgresRuntimeScope } from '../postgres/async-transaction.mts';
import { readPrivatePortfolioJson } from '../portfolio-ledger/statement.mts';
import { readGrant } from '../portfolio-ledger/workspace-query.mts';
import { digest } from '../portfolio-ledger/model.mts';
import { id, facts, monthView, version, balances, type Facts } from './facts.mts';
import { overview, review } from './review.mts';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const uuid = z.uuid();
const binding = z.strictObject({
  owner: z.string().regex(/^u-[a-f0-9]{64}$/),
  projectId: uuid,
  householdId: uuid,
  expiresAt: z.int(),
  operations: z.array(z.enum(['read', 'confirm'])),
  revoked: z.array(hash),
  reviewAccounts: z.array(id).max(64).optional()
});
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const request = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('open') }),
  z.strictObject({ action: z.literal('funds-board') }),
  z.strictObject({ action: z.literal('retirement-progress-preview'), input: z.unknown() }),
  z.strictObject({ action: z.literal('retirement-progress-history') }),
  z.strictObject({ action: z.literal('retirement-progress-read'), version: hash }),
  z.strictObject({
    action: z.literal('retirement-progress-confirm'),
    input: z.unknown(),
    preview: hash,
    confirm: z.literal(true)
  }),
  fundAssignmentRequest,
  policySave,
  policyArchive,
  z.strictObject({ action: z.literal('policies'), asOf: z.iso.date().optional() }),
  z.strictObject({ action: z.literal('cashflow-period'), from: month, through: month }),
  z.strictObject({ action: z.literal('prepare'), input: facts, parent: hash.nullable() }),
  z.strictObject({ action: z.literal('review'), draft: uuid }),
  z.strictObject({
    action: z.literal('confirm'),
    draft: uuid,
    preview: hash,
    confirm: z.literal(true)
  }),
  z.strictObject({ action: z.literal('monthly'), version: hash, month }),
  z.strictObject({ action: z.literal('resolve'), version: hash, month, handled: z.boolean() }),
  z.strictObject({
    action: z.literal('overview'),
    version: hash,
    holdings: z.array(z.string().regex(/^portfolio:[a-f0-9]{64}$/)).max(8)
  }),
  z.strictObject({
    action: z.literal('compare'),
    original: hash,
    current: hash,
    months: z.array(month).max(12)
  }),
  z.strictObject({ action: z.literal('baseline'), version: hash, confirm: z.literal(true) })
]);
type Draft = {
  kind: 'draft';
  draft: string;
  parent: string | null;
  input: Facts;
  expires: number;
  preview: string;
};
type Event =
  | RetirementProgressRecord
  | FundAssignment
  | PolicyEvent
  | Draft
  | { kind: 'review' | 'confirm'; draft: string; version: string }
  | { kind: 'resolve'; version: string; month: string; handled: boolean }
  | { kind: 'baseline'; version: string };
type Host = { projectDir: string; projectId: string; connectionString: string };
export async function householdAuthority(host: Host, write: boolean, now: () => number) {
  const { projectDir, projectId } = host;
  const grant = binding.parse(
    await readPrivatePortfolioJson(
      join(projectDir, '..', 'household-' + uuid.parse(projectId) + '.json')
    )
  );
  if (
    grant.owner !== basename(projectDir) ||
    grant.projectId !== projectId ||
    grant.expiresAt <= now() ||
    !grant.operations.includes('read') ||
    (write && !grant.operations.includes('confirm'))
  )
    throw householdError('DENIED', 'Denied');
  return grant;
}

export async function household(host: Host, raw: unknown, now = Date.now) {
  const body = request.parse(raw);
  const write = [
    'prepare',
    'review',
    'confirm',
    'resolve',
    'baseline',
    'policy-save',
    'policy-archive',
    'assign-fund',
    'retirement-progress-confirm'
  ].includes(body.action);
  const { projectDir, projectId, connectionString } = host;
  const authorize = () => householdAuthority(host, write, now);
  const authority = await authorize();
  if (
    ('version' in body && authority.revoked.includes(body.version)) ||
    (body.action === 'compare' &&
      (authority.revoked.includes(body.original) || authority.revoked.includes(body.current)))
  )
    throw householdError('REVOKED', 'Revoked');
  const scope = digest(['household@1', authority.owner, projectId, authority.householdId]);
  const holdings =
    body.action === 'overview' && body.holdings.length
      ? (await readGrant(projectDir, projectId, now())).versions
      : [];
  return withPostgresRuntimeScope(
    connectionString,
    { scope, readOnly: !write },
    async (tx, tables) => {
      if (!tables.includes('household_events') || digest(await authorize()) !== digest(authority))
        throw householdError('UNAVAILABLE', 'Unavailable');
      // Manual preview deliberately does not load household history or append events.
      if (body.action === 'retirement-progress-preview')
        return retirementProgressReview(body.input, scope);
      const { events, append, reserve } = await openHouseholdHistory<Event>(tx);
      const allowed = (v: string) => !authority.revoked.includes(v);
      if (
        body.action === 'retirement-progress-history' ||
        body.action === 'retirement-progress-read' ||
        body.action === 'retirement-progress-confirm'
      ) {
        const records = events.filter(
          (e): e is RetirementProgressRecord => e.kind === 'retirement-progress-confirmed'
        );
        const fresh = async () => {
          if (digest(await authorize()) !== digest(authority))
            throw householdError('DENIED', 'Denied');
        };
        if (body.action === 'retirement-progress-history') {
          const versions = listRetirementProgressHistory(records, scope, allowed);
          await fresh();
          return { versions };
        }
        if (body.action === 'retirement-progress-read') {
          const record = readRetirementProgressHistory(records, scope, body.version, allowed);
          await fresh();
          return { mode: 'historical-retirement-progress', persisted: true, record };
        }
        const { record, duplicate } = prepareRetirementProgressConfirmation(
          body.input,
          scope,
          body.preview,
          records,
          allowed
        );
        await fresh();
        if (!duplicate) await append(record);
        return { mode: 'confirmed-retirement-progress', persisted: true, record, duplicate };
      }
      const drafts = events.filter((e): e is Draft => e.kind === 'draft');
      const committed = events.flatMap((e) => (e.kind === 'confirm' ? [e] : []));
      const head = committed.at(-1)?.version ?? null;
      const read = (v: string) => {
        if (!allowed(v)) throw householdError('REVOKED', 'Revoked');
        const commit = committed.find((c) => c.version === v);
        const d = drafts.find((x) => x.draft === commit?.draft);
        if (!d || version(d.input, d.parent) !== v)
          throw householdError('INVALID', 'Invalid revision');
        return facts.parse(d.input);
      };
      if (body.action === 'funds-board' || body.action === 'assign-fund') {
        // Use only currently granted snapshots; never revive revoked household balances.
        const current = head && allowed(head) ? read(head) : null;
        // Portfolio snapshots are already read-only, authenticated and dated; no new provider calls.
        const granted = await readGrant(projectDir, projectId, now()).catch(() => null);
        const portfolio = granted?.versions[0] ?? null;
        const board = fundsBoard(
          current,
          head && allowed(head) ? head : null,
          portfolio,
          events.filter((e): e is FundAssignment => e.kind === 'fund-assignment'),
          allowed
        );
        if (body.action === 'funds-board') return board;
        const stored = events.findLast((e) => e.kind === 'fund-assignment' && e.key === body.key);
        if (stored?.kind === 'fund-assignment' && !allowed(stored.revision))
          throw householdError('REVOKED', 'Revoked');
        const change = assignFund(body, board);
        if (
          stored?.kind === 'fund-assignment' &&
          stored.group === change.group &&
          stored.member === change.member
        )
          return { revision: stored.revision };
        if (digest(await authorize()) !== digest(authority))
          throw householdError('DENIED', 'Denied');
        // Recheck the portfolio source identity just before saving a classification.
        const refreshed = await readGrant(projectDir, projectId, now()).catch(() => null);
        if ((refreshed?.versions[0]?.versionId ?? null) !== (portfolio?.versionId ?? null))
          throw householdError('CONFLICT', 'Portfolio changed');
        await append(change);
        return { revision: change.revision };
      }
      if (
        body.action === 'policies' ||
        body.action === 'policy-save' ||
        body.action === 'policy-archive'
      ) {
        const policies = latestPolicies(
          events.filter((e): e is PolicyEvent => e.kind === 'policy')
        );
        if (body.action === 'policies') {
          const today = body.asOf ?? new Date(now()).toISOString().slice(0, 10);
          const records = [...policies.values()]
            .filter((r) => allowed(r.revision))
            .map((r) => policyView(r, today));
          return { policies: records, matrix: policyMatrix(records, today) };
        }
        const change = changePolicy(body, policies.get(body.id), allowed);
        await append(change);
        return { id: change.id, revision: change.revision, archived: change.archived };
      }
      if (body.action === 'cashflow-period') {
        const byDraft = new Map(drafts.map((d) => [d.draft, d]));
        const indexed = committed.map((c) => ({ commit: c, draft: byDraft.get(c.draft) }));
        // Pick the newest revision that covers each requested month BEFORE applying revocation;
        // a revoked correction must not resurrect that month's older data.
        const checked = new Map<string, Facts>();
        return cashflowPeriod(body.from, body.through, (month) => {
          const row = indexed.findLast(
            ({ draft }) =>
              draft &&
              draft.input.from.slice(0, 7) <= month &&
              month <= draft.input.asOf.slice(0, 7)
          );
          if (!row?.draft || !allowed(row.commit.version)) return null;
          const v = row.commit.version;
          if (!checked.has(v)) checked.set(v, read(v));
          return checked.get(v)!;
        });
      }
      if (body.action === 'open') {
        const baseline = events.findLast((e) => e.kind === 'baseline');
        const current = head && allowed(head) ? head : null;
        return {
          head: current,
          current: current ? read(current) : null,
          baseline:
            baseline?.kind === 'baseline' && allowed(baseline.version) ? baseline.version : null,
          versions: committed
            .filter((c) => allowed(c.version))
            .map((c) => ({ version: c.version, asOf: read(c.version).asOf })),
          pending: drafts
            .filter(
              (d) =>
                d.parent === head &&
                (!head || allowed(head)) &&
                d.expires > now() &&
                !committed.some((c) => c.draft === d.draft)
            )
            .map((d) => ({ draft: d.draft, expires: d.expires, asOf: d.input.asOf }))
        };
      }
      if (body.action === 'prepare') {
        if (body.parent !== head || (head && !allowed(head)))
          throw householdError('CONFLICT', 'Stale baseline');
        // Only one competing draft can become the next head. Leave room for its review and confirmation.
        reserve(3);
        const d: Draft = {
          kind: 'draft',
          draft: randomUUID(),
          parent: head,
          input: body.input,
          expires: now() + 86400000,
          preview: version(body.input, head)
        };
        await append(d);
        return { draft: d.draft, expires: d.expires, totals: balances(d.input) };
      }
      if (body.action === 'review' || body.action === 'confirm') {
        const d = drafts.find((x) => x.draft === body.draft);
        if (
          !d ||
          !allowed(d.preview) ||
          (d.parent && !allowed(d.parent)) ||
          version(d.input, d.parent) !== d.preview
        )
          throw householdError('INVALID', 'Unknown draft');
        if (body.action === 'confirm' && body.preview !== d.preview)
          throw householdError('CONFLICT', 'Wrong preview');
        const prior = committed.find((c) => c.draft === d.draft);
        if (prior) return { version: prior.version, duplicate: true };
        if (d.expires <= now() || d.parent !== head)
          throw householdError('CONFLICT', 'Stale draft');
        const reviewed = events.some(
          (e) => e.kind === 'review' && e.draft === d.draft && e.version === d.preview
        );
        if (body.action === 'review') {
          if (!reviewed) await append({ kind: 'review', draft: d.draft, version: d.preview });
          return { ...d, totals: balances(d.input) };
        }
        if (!reviewed) throw householdError('CONFLICT', 'Review required');
        await append({ kind: 'confirm', draft: d.draft, version: d.preview });
        return { version: d.preview, duplicate: false };
      }
      if (body.action === 'compare') {
        if (new Set(body.months).size !== body.months.length)
          throw householdError('INVALID', 'Duplicate month');
        const original = read(body.original),
          current = read(body.current);
        if (current.asOf < original.asOf) throw householdError('INVALID', 'Reversed dates');
        return {
          original: body.original,
          current: body.current,
          ...review(original, current, body.months, current.valuationChange?.cents ?? null)
        };
      }
      const input = read(body.version);
      if (body.action === 'baseline') {
        if (events.findLast((event) => event.kind === 'baseline')?.version !== body.version)
          await append({ kind: 'baseline', version: body.version });
        return { baseline: body.version };
      }
      if (body.action === 'overview') {
        const selected = body.holdings.map((id) => {
          const v = holdings.find((x) => x.versionId === id);
          if (!v) throw householdError('INVALID', 'Unknown snapshot');
          return v;
        });
        return { version: body.version, ...overview(input, selected) };
      }
      const detail = monthView(input, body.month);
      const history = events.flatMap((e) =>
        e.kind === 'resolve' && e.version === body.version && e.month === body.month
          ? [e.handled]
          : []
      );
      if (body.action === 'resolve' && history.at(-1) !== body.handled) {
        await append({
          kind: 'resolve',
          version: body.version,
          month: body.month,
          handled: body.handled
        });
        history.push(body.handled);
      }
      return { version: body.version, detail, history };
    }
  );
}
