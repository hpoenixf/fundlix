// An explicitly scoped, offline reconciliation of confirmed inputs, not an account ledger.
type Obj = Record<string, unknown>;
const invalid = (code: string): never => {
  throw Error(code);
};
function exact(raw: unknown, keys: string[]): Obj {
  if (
    typeof raw !== 'object' ||
    raw === null ||
    Array.isArray(raw) ||
    Object.keys(raw).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(raw, k))
  )
    return invalid('RETIREMENT_ATTRIBUTION_INPUT');
  return raw as Obj;
}
const id = (v: unknown): string => {
  if (typeof v !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(v))
    return invalid('RETIREMENT_ATTRIBUTION_ID');
  return v;
};
const source = (v: unknown): string => {
  if (typeof v !== 'string' || v.trim().length === 0 || v.length > 120)
    return invalid('RETIREMENT_ATTRIBUTION_SOURCE');
  return v.trim();
};
const day = (v: unknown): string => {
  if (
    typeof v !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(v) ||
    !Number.isFinite(Date.parse(v)) ||
    new Date(v).toISOString().slice(0, 10) !== v
  )
    return invalid('RETIREMENT_ATTRIBUTION_PERIOD');
  return v;
};
// Integer-cent strings, rather than rounded JSON numbers.
const cents = (v: unknown, signed = false): bigint => {
  if (typeof v !== 'string' || !/^(?:0|-?[1-9]\d{0,12})$/.test(v))
    return invalid('RETIREMENT_ATTRIBUTION_AMOUNT');
  const n = BigInt(v);
  if (n > 1000000000000n || n < (signed ? -1000000000000n : 0n))
    return invalid('RETIREMENT_ATTRIBUTION_AMOUNT');
  return n;
};
const array = (v: unknown, max: number): unknown[] => {
  if (!Array.isArray(v) || v.length > max) return invalid('RETIREMENT_ATTRIBUTION_INPUT');
  return v;
};
const asText = (n: bigint | null) => (n === null ? null : n.toString());

export function reviewRetirementAttribution(raw: unknown) {
  const i = exact(raw, [
    'schemaVersion',
    'currency',
    'annualNetReturnBps',
    'annualInflationBps',
    'targetId',
    'openingAsOf',
    'closingAsOf',
    'accounts',
    'plan',
    'opening',
    'closing',
    'coverage',
    'events'
  ]);
  if (
    i.schemaVersion !== 'retirement-attribution@1' ||
    i.currency !== 'CNY' ||
    i.annualNetReturnBps !== 0 ||
    i.annualInflationBps !== 0
  )
    return invalid('RETIREMENT_ATTRIBUTION_CONTRACT');
  const targetId = id(i.targetId);
  const from = day(i.openingAsOf);
  const through = day(i.closingAsOf);
  if (from >= through) return invalid('RETIREMENT_ATTRIBUTION_PERIOD');

  const accounts = new Map<string, { purpose: 'target' | 'other'; source: string }>();
  for (const input of array(i.accounts, 64)) {
    const row = exact(input, ['id', 'purpose', 'source']);
    const key = id(row.id);
    if (accounts.has(key) || (row.purpose !== 'target' && row.purpose !== 'other'))
      return invalid('RETIREMENT_ATTRIBUTION_SCOPE');
    accounts.set(key, { purpose: row.purpose, source: source(row.source) });
  }
  const targetIds = [...accounts]
    .filter(([, a]) => a.purpose === 'target')
    .map(([key]) => key)
    .sort();
  if (!targetIds.length) return invalid('RETIREMENT_ATTRIBUTION_SCOPE');
  const included = (key: unknown) => {
    const a = accounts.get(id(key));
    if (!a) return invalid('RETIREMENT_ATTRIBUTION_SCOPE');
    return a.purpose === 'target';
  };
  const snapshot = (raw: unknown) => {
    if (raw === null) return null;
    const s = exact(raw, ['accountIds', 'cents', 'source']);
    const keys = array(s.accountIds, 64).map(id).sort();
    if (keys.length !== targetIds.length || keys.some((k, index) => k !== targetIds[index]))
      return invalid('RETIREMENT_ATTRIBUTION_SCOPE');
    return { cents: cents(s.cents), source: source(s.source) };
  };
  const p = exact(i.plan, ['openingCents', 'contributionCents', 'source']);
  const plannedOpening = cents(p.openingCents);
  const plannedContribution = cents(p.contributionCents);
  const planSource = source(p.source);
  const opening = snapshot(i.opening);
  const closing = snapshot(i.closing);
  const cover = exact(i.coverage, ['contribution', 'valuation', 'transfer']);
  const confirmed = (v: unknown) => (v === null ? null : source(v));
  // A coverage source attests the entire period. Individual rows alone do not.
  const coverage = {
    contribution: confirmed(cover.contribution),
    valuation: confirmed(cover.valuation),
    transfer: confirmed(cover.transfer)
  };
  const observed = { contribution: 0n, valuation: 0n, transfer: 0n };
  const counts = { contribution: 0, valuation: 0, transfer: 0 };
  const evidence: Obj[] = [];
  const seen = new Set<string>();
  for (const rawEvent of array(i.events, 2048)) {
    if (typeof rawEvent !== 'object' || rawEvent === null)
      return invalid('RETIREMENT_ATTRIBUTION_INPUT');
    const kind = (rawEvent as Obj).kind;
    if (kind !== 'contribution' && kind !== 'valuation' && kind !== 'transfer')
      return invalid('RETIREMENT_ATTRIBUTION_INPUT');
    const e = exact(
      rawEvent,
      kind === 'transfer'
        ? ['id', 'kind', 'date', 'currency', 'source', 'cents', 'fromAccountId', 'toAccountId']
        : ['id', 'kind', 'date', 'currency', 'source', 'cents', 'accountId']
    );
    const key = id(e.id),
      date = day(e.date);
    if (seen.has(key)) return invalid('RETIREMENT_ATTRIBUTION_DUPLICATE');
    seen.add(key);
    // Opening is an observed close. Subsequent flow interval is (opening, closing].
    if (date <= from || date > through) return invalid('RETIREMENT_ATTRIBUTION_PERIOD');
    if (e.currency !== 'CNY') return invalid('RETIREMENT_ATTRIBUTION_CONTRACT');
    const amount = cents(e.cents, kind === 'valuation');
    counts[kind]++;
    let targetEffect = amount;
    if (kind === 'transfer') {
      if (e.fromAccountId === e.toAccountId || amount <= 0n)
        return invalid('RETIREMENT_ATTRIBUTION_SCOPE');
      const fromTarget = included(e.fromAccountId),
        toTarget = included(e.toAccountId);
      if (!fromTarget && !toTarget) return invalid('RETIREMENT_ATTRIBUTION_SCOPE');
      targetEffect = (toTarget ? amount : 0n) - (fromTarget ? amount : 0n);
      observed.transfer += targetEffect;
    } else {
      if (!included(e.accountId)) return invalid('RETIREMENT_ATTRIBUTION_SCOPE');
      observed[kind] += amount;
    }
    evidence.push({
      id: key,
      kind,
      date,
      source: source(e.source),
      cents: amount.toString(),
      targetEffectCents: targetEffect.toString(),
      ...(kind === 'transfer'
        ? {
            fromAccountId: e.fromAccountId,
            toAccountId: e.toAccountId,
            classification: 'transfer-not-valuation'
          }
        : { accountId: e.accountId })
    });
  }
  const components = {
    openingVariance: opening === null ? null : opening.cents - plannedOpening,
    contributionVariance:
      coverage.contribution === null ? null : observed.contribution - plannedContribution,
    valuation: coverage.valuation === null ? null : observed.valuation,
    transfer: coverage.transfer === null ? null : observed.transfer
  };
  const difference =
    closing === null ? null : closing.cents - (plannedOpening + plannedContribution);
  const explained = Object.values(components).reduce<bigint>((n, c) => n + (c ?? 0n), 0n);
  const unattributed = difference === null ? null : difference - explained;
  const missing = [
    ...(closing === null ? ['closing'] : []),
    ...Object.entries(components)
      .filter(([, v]) => v === null)
      .map(([k]) => k)
  ];
  return {
    schemaVersion: 'retirement-attribution-result@1',
    currency: 'CNY',
    unit: 'cents',
    targetId,
    openingAsOf: from,
    closingAsOf: through,
    targetAccountIds: targetIds,
    scopeSources: [...accounts].map(([accountId, a]) => ({ accountId, ...a })),
    planSource,
    openingSource: opening?.source ?? null,
    closingSource: closing?.source ?? null,
    coverage,
    evidence,
    plannedClosingCents: (plannedOpening + plannedContribution).toString(),
    actualClosingCents: asText(closing?.cents ?? null),
    differenceCents: asText(difference),
    components: Object.fromEntries(Object.entries(components).map(([k, v]) => [k, asText(v)])),
    observedCents: Object.fromEntries(
      (Object.keys(observed) as (keyof typeof observed)[]).map((k) => [
        k,
        coverage[k] === null && counts[k] === 0 ? null : observed[k].toString()
      ])
    ),
    unattributedCents: asText(unattributed),
    missing,
    status: missing.length ? 'incomplete' : unattributed === 0n ? 'reconciled' : 'unreconciled'
  };
}
