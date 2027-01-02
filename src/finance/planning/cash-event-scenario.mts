import { projectCashEvents } from './cash-events.mts';

type Projection = ReturnType<typeof projectCashEvents>;
type Row = Projection['events'][number];
type Pause = {
  id: string;
  eventId: string;
  actor: string;
  from: Projection['from'];
  through: Projection['through'];
};

function exactObject(value: unknown, keys: readonly string[], code: string) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw Error(code);
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== keys.length || keys.some((key) => !Object.hasOwn(record, key)))
    throw Error(code);
  return record;
}

function pause(value: unknown, baseline: Projection): Pause {
  const input = exactObject(
    value,
    ['id', 'eventId', 'actor', 'from', 'through'],
    'CASH_SCENARIO_INPUT'
  );
  const { id, eventId, actor } = input;
  if (
    typeof id !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(id) ||
    id.trim() !== id ||
    typeof eventId !== 'string' ||
    typeof actor !== 'string'
  )
    throw Error('CASH_SCENARIO_IDENTITY');
  // Use the original date/window contract without generating new money events.
  const { from, through } = projectCashEvents({
    schemaVersion: 'cash-events@1',
    currency: baseline.currency,
    from: input.from,
    through: input.through,
    events: []
  });
  if (from < baseline.from || through > baseline.through) throw Error('CASH_SCENARIO_WINDOW');
  return { id, eventId, actor, from, through };
}

const inRange = (row: Row, change: Pause) => row.date >= change.from && row.date <= change.through;

// A hypothetical difference over already projected income occurrences. It
// never changes their original anchors, source identity or transfer accounting.
export function compareCashEventScenario(raw: unknown) {
  const input = exactObject(raw, ['schemaVersion', 'baseline', 'pauses'], 'CASH_SCENARIO_INPUT');
  if (input.schemaVersion !== 'cash-event-scenario@1') throw Error('CASH_SCENARIO_VERSION');
  if (!Array.isArray(input.pauses) || input.pauses.length > 128) throw Error('CASH_SCENARIO_LIMIT');
  const baseline = projectCashEvents(input.baseline);
  const unique = new Map<string, Pause>();
  for (const value of input.pauses) {
    const parsed = pause(value, baseline);
    const previous = unique.get(parsed.id);
    if (previous && JSON.stringify(previous) !== JSON.stringify(parsed))
      throw Error('CASH_SCENARIO_DUPLICATE_CONFLICT');
    unique.set(parsed.id, parsed);
  }
  const pauses = [...unique.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const byEvent = new Map<string, Row[]>();
  for (const row of baseline.events) {
    const rows = byEvent.get(row.id) ?? [];
    rows.push(row);
    byEvent.set(row.id, rows);
  }
  const byTarget = new Map<string, Pause[]>();
  for (const change of pauses) {
    const rows = byEvent.get(change.eventId);
    if (!rows || rows[0].actor !== change.actor || rows[0].direction !== 'inflow')
      throw Error('CASH_SCENARIO_TARGET');
    if (!rows.some((row) => inRange(row, change))) throw Error('CASH_SCENARIO_NO_OCCURRENCE');
    const group = byTarget.get(change.eventId) ?? [];
    group.push(change);
    byTarget.set(change.eventId, group);
  }

  const suppressed: { event: Row; pauseIds: string[] }[] = [];
  let lost = 0n;
  const retained = baseline.events.filter((event) => {
    const pauseIds = (byTarget.get(event.id) ?? [])
      .filter((change) => inRange(event, change))
      .map((change) => change.id);
    if (!pauseIds.length) return true;
    // Overlapping changes still remove the original occurrence only once.
    lost += BigInt(event.amountCents);
    suppressed.push({ event, pauseIds });
    return false;
  });

  return {
    schemaVersion: 'cash-event-scenario-result@1',
    currency: baseline.currency,
    unit: baseline.unit,
    baseline,
    pauses,
    scenario: {
      // The complete alternative is assumed; retained rows keep their source basis.
      basis: 'assumed',
      totals: {
        inflowCents: (BigInt(baseline.totals.inflowCents) - lost).toString(),
        outflowCents: baseline.totals.outflowCents,
        netCents: (BigInt(baseline.totals.netCents) - lost).toString()
      },
      events: structuredClone(retained),
      transfers: structuredClone(baseline.transfers)
    },
    delta: {
      inflowCents: (-lost).toString(),
      outflowCents: '0',
      netCents: (-lost).toString()
    },
    suppressed: structuredClone(suppressed)
  };
}
