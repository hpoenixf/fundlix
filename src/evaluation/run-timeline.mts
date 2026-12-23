import { readTimeline } from '../runtime/observe.mts';

// Rows originate from fixture-run.json; validate the projected identity before reading a directory.
type Run = Partial<
  Record<'status' | 'runId' | 'rootId' | 'directory' | 'code' | 'toolsDispatched', unknown>
>;
type Events = Awaited<ReturnType<typeof readTimeline>>['entries'];
type Reader = (directory: string) => Promise<{ entries: Events }>;
type Timeline =
  | { status: 'not-run' }
  | {
      status: 'unavailable';
      code: 'RUN_IDENTITY_UNAVAILABLE' | 'RUN_LOG_MISSING' | 'RUN_LOG_UNREADABLE';
    }
  | { status: 'mismatch'; code: 'TIMELINE_RUN_MISMATCH' | 'TIMELINE_OUTCOME_MISMATCH' }
  | { status: 'incomplete'; code: 'TIMELINE_INCOMPLETE'; events: Events }
  | { status: 'available'; events: Events };

export const isEvalIdentity = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(value);

export async function readEvalTimeline(
  run: Run | undefined | null,
  reader: Reader = readTimeline
): Promise<Timeline> {
  if (run?.status === 'not-run') return { status: 'not-run' };
  if (
    !run ||
    !isEvalIdentity(run.runId) ||
    !isEvalIdentity(run.rootId) ||
    typeof run.directory !== 'string'
  ) {
    return { status: 'unavailable', code: 'RUN_IDENTITY_UNAVAILABLE' };
  }
  let events: Events;
  try {
    events = (await reader(run.directory)).entries;
  } catch (error) {
    return {
      status: 'unavailable',
      code:
        typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
          ? 'RUN_LOG_MISSING'
          : 'RUN_LOG_UNREADABLE'
    };
  }
  if (events.some((event) => event.runId !== run.runId || event.rootId !== run.rootId)) {
    return { status: 'mismatch', code: 'TIMELINE_RUN_MISMATCH' };
  }
  const end = events.at(-1);
  const complete =
    events[0]?.type === 'run_started' &&
    end?.type === 'run_finished' &&
    end.settlementPhase === 'pre-settlement' &&
    end.terminalAuthority === 'Runtime.return' &&
    events.every((event, index) => event.sequence === index + 1) &&
    events.filter((event) => event.type === 'run_finished').length === 1;
  if (
    complete &&
    (end.status !== run.status ||
      end.code !== (run.code ?? null) ||
      end.toolsDispatched !== run.toolsDispatched)
  ) {
    return { status: 'mismatch', code: 'TIMELINE_OUTCOME_MISMATCH' };
  }
  return complete
    ? { status: 'available', events }
    : { status: 'incomplete', code: 'TIMELINE_INCOMPLETE', events };
}

// Replay projects only the verified timeline above. These observations do not
// constitute a model judgment, new work, or an adopted artifact.
const toolStatuses = ['succeeded', 'rejected', 'failed', 'unknown'] as const;
export const MAX_REPLAY_ELAPSED_MS = 24 * 60 * 60 * 1000;
type ToolCounts = Record<(typeof toolStatuses)[number] | 'dispatched', number>;
type ReplayToolResults =
  | { status: 'unavailable'; counts: null }
  | { status: 'partial' | 'issues' | 'verified'; counts: ToolCounts };

export function inspectReplayToolResults(timeline: Timeline | undefined): ReplayToolResults {
  if (!timeline || !('events' in timeline)) return { status: 'unavailable', counts: null };
  const counts: ToolCounts = { succeeded: 0, rejected: 0, failed: 0, unknown: 0, dispatched: 0 };
  const seen = new Set<string>();
  let incomplete = timeline.status !== 'available';
  for (const event of timeline.events) {
    if (event.type !== 'tool_result') continue;
    const status = toolStatuses.find((value) => value === event.status);
    if (
      typeof event.dispatched !== 'boolean' ||
      status === undefined ||
      typeof event.callId !== 'string' ||
      seen.has(event.callId)
    ) {
      incomplete = true;
      continue;
    }
    seen.add(event.callId);
    counts[status]++;
    if (event.dispatched) counts.dispatched++;
  }
  const totalDispatched = timeline.events.at(-1)?.toolsDispatched;
  if (totalDispatched !== counts.dispatched) incomplete = true;
  return {
    status: incomplete
      ? 'partial'
      : counts.rejected || counts.failed || counts.unknown
        ? 'issues'
        : 'verified',
    counts
  };
}

const elapsed = (value: unknown) =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value <= MAX_REPLAY_ELAPSED_MS
    ? value
    : null;

function stepTime(events: Events | undefined, types: readonly string[]) {
  if (!events) return null;
  let total = 0;
  let found = false;
  for (const event of events) {
    if (!types.includes(event.type)) continue;
    if (event.durationMs === undefined) return null;
    found = true;
    total += event.durationMs;
  }
  return found ? elapsed(Math.round(total)) : null;
}

export function inspectReplayTiming(elapsedMs: unknown, timeline: Timeline | undefined) {
  const events = timeline && 'events' in timeline ? timeline.events : undefined;
  const wallMs = elapsed(elapsedMs);
  const modelMs = stepTime(events, ['model_proposal', 'summary_proposal']);
  const toolMs = stepTime(events, ['tool_result']);
  const status =
    wallMs !== null
      ? 'wall-clock'
      : modelMs !== null || toolMs !== null
        ? 'recorded-steps'
        : 'unavailable';
  const stepCoverage =
    modelMs === null && toolMs === null
      ? 'unavailable'
      : timeline?.status === 'available'
        ? 'complete'
        : 'partial';
  return { status, wallMs, modelMs, toolMs, stepCoverage } as const;
}
