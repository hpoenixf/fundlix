// Readback presentation only: no action authority, replay, or new receipt storage.
export const WORKSPACE_ACTION_CARD_SCHEMA = 'workspace-action-card@1' as const;
export type WorkspaceActionStatus =
  'proposed' | 'awaiting-confirmation' | 'succeeded' | 'failed' | 'unknown';
export type WorkspaceActionCardHeader<Type extends string, ObjectType extends string> = {
  schemaVersion: typeof WORKSPACE_ACTION_CARD_SCHEMA;
  type: Type;
  status: WorkspaceActionStatus;
  object: { type: ObjectType; id?: string };
  actionId?: string;
};
type Header = WorkspaceActionCardHeader<'memory-update', 'owner-memory'>;
type Decision = 'explicit' | 'suggested';
type Base = Header & { decision: Decision };
export type MemoryActionCard =
  | (Base & {
      status: 'awaiting-confirmation';
      decision: 'suggested';
      actionId: string;
      body: string;
    })
  | (Base & { status: 'succeeded'; body: string; receipt: { id: string; version: number } })
  | (Base & { status: 'failed'; disposition: 'deleted' | 'disabled' | 'changed' })
  | (Base & { status: 'unknown' });

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
const validId = (id: unknown): id is string =>
  typeof id === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id);
const validCall = (id: unknown): id is string =>
  typeof id === 'string' && id.length > 0 && id.length <= 200 && !/[\u0000-\u001f\u007f]/u.test(id);
const validBody = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 240 &&
  new TextEncoder().encode(value).byteLength <= 768;

// The original owner-scoped memory read is the only source of truth.
export function projectMemoryActionCard(value: unknown): MemoryActionCard | undefined {
  const r = record(value);
  if (!r || (r.decision !== 'explicit' && r.decision !== 'suggested')) return;
  const base: Omit<Base, 'status'> = {
    schemaVersion: WORKSPACE_ACTION_CARD_SCHEMA,
    type: 'memory-update' as const,
    object: { type: 'owner-memory' as const },
    decision: r.decision
  };
  if (
    r.status === 'saved' &&
    validBody(r.body) &&
    validId(r.id) &&
    typeof r.version === 'number' &&
    Number.isSafeInteger(r.version) &&
    r.version > 0
  ) {
    return {
      ...base,
      status: 'succeeded',
      object: { ...base.object, id: r.id },
      body: r.body,
      receipt: { id: r.id, version: r.version }
    };
  }
  if (
    r.status === 'confirmation-required' &&
    r.decision === 'suggested' &&
    validBody(r.body) &&
    validCall(r.callId)
  ) {
    return {
      ...base,
      status: 'awaiting-confirmation',
      decision: 'suggested',
      actionId: r.callId,
      body: r.body
    };
  }
  if (r.status === 'deleted' || r.status === 'disabled' || r.status === 'changed')
    return { ...base, status: 'failed', disposition: r.status };
  // The legacy "not-saved" covers unknown outcomes, not a proven failed write.
  return { ...base, status: 'unknown' };
}

export function memoryActionCard(value: unknown, cards?: unknown): MemoryActionCard | undefined {
  const legacy = projectMemoryActionCard(value);
  // Old hosts and pending clients may still carry only the original receipt.
  if (cards === undefined) return legacy;
  const supplied = Array.isArray(cards)
    ? cards.map(record).filter((c) => c?.type === 'memory-update')
    : [];
  if (!supplied.length && Array.isArray(cards)) return legacy;
  // V1 is a strict projection of that same receipt, not independently trusted
  // text. A disagreement must never render success or enable a new write.
  if (supplied.length === 1 && legacy && JSON.stringify(supplied[0]) === JSON.stringify(legacy))
    return legacy;
  return legacy
    ? {
        schemaVersion: WORKSPACE_ACTION_CARD_SCHEMA,
        type: 'memory-update',
        status: 'unknown',
        object: { type: 'owner-memory' },
        decision: legacy.decision
      }
    : undefined;
}
