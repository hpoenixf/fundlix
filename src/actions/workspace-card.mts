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
// JSON object field order is not part of the wire contract. Match exactly
// the projected fields and values, including nested receipt identity.
function matchesProjection(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true;
  const a = record(actual),
    e = record(expected);
  return (
    !!a &&
    !!e &&
    Object.keys(a).length === Object.keys(e).length &&
    Object.entries(e).every(
      ([key, value]) => Object.hasOwn(a, key) && matchesProjection(a[key], value)
    )
  );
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
  if (supplied.length === 1 && legacy && matchesProjection(supplied[0], legacy)) return legacy;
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

export type OwnerScheduleProposal =
  | {
      kind: 'clarification';
      missing: 'frequency' | 'time' | 'question' | 'unsupported-timing' | 'time-zone';
      requestId: string;
    }
  | {
      kind: 'draft';
      question: string;
      localTime: string;
      onceOn?: string;
      requestId: string;
      status: 'draft' | 'saved' | 'unknown';
      compilation: 'pending' | 'compiled' | 'unconfirmed';
      compiledPrompt?: string;
      enabled?: boolean;
      archived?: boolean;
    };
type ScheduleHeader = WorkspaceActionCardHeader<'schedule-create', 'scheduled-task'> & {
  actionId: string;
};
export type ScheduleActionCard =
  | (ScheduleHeader & { status: 'proposed' | 'awaiting-confirmation' | 'unknown' })
  | (ScheduleHeader & { status: 'succeeded'; receipt: { id: string }; disposition?: 'archived' });

// Only a saved row in the existing Owner Watch readback is success; the
// proposal ID is stable across its compiled or explicit-original draft.
export function projectScheduleActionCard(value: unknown): ScheduleActionCard | undefined {
  const p = record(value);
  if (!p || typeof p.requestId !== 'string' || !/^w[a-f0-9]{24}$/u.test(p.requestId)) return;
  const header: Omit<ScheduleHeader, 'status'> = {
    schemaVersion: WORKSPACE_ACTION_CARD_SCHEMA,
    type: 'schedule-create',
    object: { type: 'scheduled-task' },
    actionId: p.requestId
  };
  if (
    p.kind === 'clarification' &&
    ['frequency', 'time', 'question', 'unsupported-timing', 'time-zone'].includes(String(p.missing))
  )
    return { ...header, status: 'proposed' };
  if (
    p.kind === 'draft' &&
    typeof p.question === 'string' &&
    p.question.length > 0 &&
    typeof p.localTime === 'string' &&
    /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(p.localTime) &&
    ['pending', 'compiled', 'unconfirmed'].includes(String(p.compilation))
  ) {
    if (
      p.status === 'saved' &&
      typeof p.enabled === 'boolean' &&
      (p.archived !== true || p.enabled === false)
    )
      return {
        ...header,
        status: 'succeeded',
        object: { ...header.object, id: p.requestId },
        receipt: { id: p.requestId },
        ...(p.archived === true ? { disposition: 'archived' as const } : {})
      };
    if (p.status === 'draft') {
      if (p.compilation === 'pending') return { ...header, status: 'proposed' };
      if (
        p.compilation === 'unconfirmed' ||
        (p.compilation === 'compiled' &&
          typeof p.compiledPrompt === 'string' &&
          p.compiledPrompt.length > 0)
      )
        return { ...header, status: 'awaiting-confirmation' };
    }
  }
  return { ...header, status: 'unknown' };
}

export function scheduleActionCard(
  value: unknown,
  cards?: unknown
): ScheduleActionCard | undefined {
  const projected = projectScheduleActionCard(value);
  if (cards === undefined) return projected;
  const supplied = Array.isArray(cards)
    ? cards.map(record).filter((c) => c?.type === 'schedule-create')
    : [];
  if (!supplied.length && Array.isArray(cards)) return projected;
  if (supplied.length === 1 && projected && matchesProjection(supplied[0], projected))
    return projected;
  return projected
    ? {
        schemaVersion: WORKSPACE_ACTION_CARD_SCHEMA,
        type: 'schedule-create',
        status: 'unknown',
        object: { type: 'scheduled-task' },
        actionId: projected.actionId
      }
    : undefined;
}
