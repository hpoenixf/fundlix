import { cents, money } from '../cashfloor-core.mjs';

const fail = (code: string): never => {
  throw new Error(code);
};
function object(value: unknown, keys: readonly string[]) {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return fail('PRINCIPAL_INPUT');
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some((key) => !Object.hasOwn(row, key)))
    return fail('PRINCIPAL_INPUT');
  return row;
}
function identity(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(value))
    return fail('PRINCIPAL_ID');
  return value;
}
function amount(value: unknown) {
  try {
    return cents(value, 'amount');
  } catch {
    return fail('PRINCIPAL_AMOUNT');
  }
}
function cny(value: unknown) {
  if (value !== 'CNY') return fail('PRINCIPAL_CURRENCY');
  return value;
}
function date(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000'))
    return fail('PRINCIPAL_DATE');
  const d = new Date(value + 'T00:00:00.000Z');
  if (!Number.isFinite(+d) || d.toISOString().slice(0, 10) !== value) return fail('PRINCIPAL_DATE');
  return value;
}
function rows(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) return fail('PRINCIPAL_INPUT');
  return value;
}
const kinds = [
  'cash',
  'financial',
  'restricted-cash',
  'restricted-financial',
  'non-investable'
] as const;
type AssetKind = (typeof kinds)[number];
const purposes = ['emergency', 'education', 'near-term', 'other'] as const;
type Purpose = (typeof purposes)[number];
function assetKind(value: unknown): AssetKind {
  if (!kinds.some((kind) => value === kind)) return fail('PRINCIPAL_ASSET_KIND');
  return value as AssetKind;
}
function purpose(value: unknown): Purpose {
  if (!purposes.some((p) => value === p)) return fail('PRINCIPAL_RESERVATION');
  return value as Purpose;
}
type Reservation = { id: string; assetId: string; purpose: Purpose; amount: bigint };

// One explicitly listed valuation snapshot; no portfolio lookup, asset inference,
// liquidation estimate, or approval. Unique reservation identities denote
// non-overlapping portions of the asset, confirmed by the caller.
export function calculateAvailablePrincipal(raw: unknown) {
  const input = object(raw, [
    'schemaVersion',
    'currency',
    'asOf',
    'assets',
    'liabilities',
    'reservations',
    'distinctReservationsNonOverlapping'
  ]);
  if (input.schemaVersion !== 'available-principal@1') return fail('PRINCIPAL_INPUT');
  const currency = cny(input.currency);
  const asOf = date(input.asOf);
  if (input.distinctReservationsNonOverlapping !== true) return fail('PRINCIPAL_OVERLAP_UNKNOWN');
  const assets = rows(input.assets, 128).map((value) => {
    const a = object(value, ['id', 'kind', 'amount', 'currency']);
    cny(a.currency);
    return { id: identity(a.id), kind: assetKind(a.kind), amount: amount(a.amount) };
  });
  if (!assets.length) return fail('PRINCIPAL_INPUT');
  const indexed = new Map(assets.map((a) => [a.id, a]));
  if (indexed.size !== assets.length) return fail('PRINCIPAL_DUPLICATE_ASSET');
  const liabilities = rows(input.liabilities, 128).map((value) => {
    const l = object(value, ['id', 'amount', 'currency']);
    cny(l.currency);
    return { id: identity(l.id), amount: amount(l.amount) };
  });
  if (new Set(liabilities.map((l) => l.id)).size !== liabilities.length)
    return fail('PRINCIPAL_DUPLICATE_LIABILITY');
  const reservations = new Map<string, Reservation>();
  for (const value of rows(input.reservations, 256)) {
    const r = object(value, ['id', 'assetId', 'purpose', 'amount', 'currency']);
    cny(r.currency);
    const next = {
      id: identity(r.id),
      assetId: identity(r.assetId),
      purpose: purpose(r.purpose),
      amount: amount(r.amount)
    };
    const asset = indexed.get(next.assetId);
    if (!asset || asset.kind === 'non-investable') return fail('PRINCIPAL_RESERVATION_ASSET');
    const prior = reservations.get(next.id);
    if (prior) {
      if (
        prior.assetId !== next.assetId ||
        prior.purpose !== next.purpose ||
        prior.amount !== next.amount
      )
        return fail('PRINCIPAL_RESERVATION_CONFLICT');
      continue;
    }
    reservations.set(next.id, next);
  }
  let grossAssets = 0n,
    totalLiabilities = 0n,
    investableAssets = 0n,
    occupied = 0n,
    availableCash = 0n,
    availableRetirementPrincipal = 0n;
  for (const l of liabilities) totalLiabilities += l.amount;
  const breakdown = assets.map((asset) => {
    const specifiedReservations = [...reservations.values()].filter((r) => r.assetId === asset.id);
    const reserved = specifiedReservations.reduce((total, r) => total + r.amount, 0n);
    if (reserved > asset.amount) return fail('PRINCIPAL_OVERALLOCATED_ASSET');
    const investable = asset.kind !== 'non-investable';
    // A reservation within the SAME wholly restricted asset does not reduce
    // any other asset or reduce the locked asset a second time.
    const locked = asset.kind === 'restricted-cash' || asset.kind === 'restricted-financial';
    const blocked = locked ? asset.amount : reserved;
    const free = investable ? asset.amount - blocked : 0n;
    const cash = asset.kind === 'cash' ? free : 0n;
    grossAssets += asset.amount;
    if (investable) {
      investableAssets += asset.amount;
      occupied += blocked;
    }
    availableCash += cash;
    availableRetirementPrincipal += free;
    return {
      id: asset.id,
      kind: asset.kind,
      amount: money(asset.amount),
      specifiedReservations: money(reserved),
      reservationIds: specifiedReservations.map((r) => r.id),
      occupiedInvestable: money(investable ? blocked : 0n),
      availableCash: money(cash),
      availableRetirementPrincipal: money(free)
    };
  });
  return {
    schemaVersion: 'available-principal-result@1',
    currency,
    asOf,
    scope: 'listed-snapshot-only',
    basis: {
      completeness: 'not-verified',
      investable: 'financial-assets-including-restricted',
      liabilities: 'net-assets-only; reserve near-term payments explicitly',
      reservations: 'same ID, asset, purpose and amount; distinct IDs declared non-overlapping',
      retirementPrincipal: 'unoccupied investable valuation, not verified liquid cash'
    },
    totals: {
      grossAssets: money(grossAssets),
      liabilities: money(totalLiabilities),
      netAssets: money(grossAssets - totalLiabilities),
      investableAssets: money(investableAssets),
      occupiedInvestable: money(occupied),
      availableCash: money(availableCash),
      availableRetirementPrincipal: money(availableRetirementPrincipal)
    },
    assets: breakdown,
    reservations: [...reservations.values()].map((r) => ({ ...r, amount: money(r.amount) }))
  };
}
