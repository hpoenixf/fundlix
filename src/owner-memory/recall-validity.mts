// Explicit fact-effective time only. This decision grants neither recall nor
// authority to persist metadata; storage and session checks belong to the host.
export type MemoryFactValidity =
  | Readonly<{ kind: 'temporary'; effectiveFrom: string | null; expiresAt: string | null }>
  | Readonly<{ kind: 'long-term-preference'; effectiveFrom: string | null }>;

export type MemoryValidityState = 'active' | 'expired' | 'not-yet-effective' | 'unknown-date';

function utcInstant(value: unknown): number {
  // Reject local dates and normalized impossible dates, rather than assigning
  // them the host timezone or moving them into a different calendar day.
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)
  )
    throw new TypeError('MEMORY_VALIDITY_INSTANT');
  const stamp = Date.parse(value);
  const canonical = value.length === 20 ? value.slice(0, -1) + '.000Z' : value;
  if (!Number.isFinite(stamp) || new Date(stamp).toISOString() !== canonical)
    throw new TypeError('MEMORY_VALIDITY_INSTANT');
  return stamp;
}

/** Evaluate explicit, owner-confirmed timing at a caller-supplied fact time.
 * A missing bound is unknown, not an inferred date or an open interval.
 * Only an explicitly long-term preference has no expiry by definition.
 */
export function classifyMemoryValidity(
  validity: MemoryFactValidity | null | undefined,
  asOf: string
): MemoryValidityState {
  const at = utcInstant(asOf);
  if (validity === null || validity === undefined) return 'unknown-date';
  if (typeof validity !== 'object' || Array.isArray(validity))
    throw new TypeError('MEMORY_VALIDITY_INPUT');
  const keys = Object.keys(validity).sort().join(',');
  if (validity.kind === 'long-term-preference' && keys === 'effectiveFrom,kind') {
    if (validity.effectiveFrom === null) return 'unknown-date';
    return at < utcInstant(validity.effectiveFrom) ? 'not-yet-effective' : 'active';
  }
  if (validity.kind !== 'temporary' || keys !== 'effectiveFrom,expiresAt,kind')
    throw new TypeError('MEMORY_VALIDITY_INPUT');
  const start = validity.effectiveFrom === null ? null : utcInstant(validity.effectiveFrom);
  const end = validity.expiresAt === null ? null : utcInstant(validity.expiresAt);
  if (start !== null && end !== null && start >= end)
    throw new TypeError('MEMORY_VALIDITY_INTERVAL');
  // A known boundary can establish non-applicability even if the other is
  // unknown; both bounds are needed to establish current applicability.
  if (start !== null && at < start) return 'not-yet-effective';
  if (end !== null && at >= end) return 'expired';
  return start === null || end === null ? 'unknown-date' : 'active';
}
