import { readTimeline } from '../runtime/observe.mts';

import type { evaluateRuns } from './evaluate.mts';
import { isEvalIdentity as isIdentity, readEvalTimeline } from './run-timeline.mts';
export { readEvalTimeline };

type EvaluationRow = Awaited<ReturnType<typeof evaluateRuns>>['cases'][number];
type IdFields = Partial<Readonly<Record<'artifactId' | 'revisionId' | 'sha256', unknown>>>;
type FixtureRun = NonNullable<Parameters<typeof readEvalTimeline>[0]> & {
  readonly caseId: EvaluationRow['caseId'];
  readonly rounds?: unknown;
  readonly logErrors?: readonly unknown[] | null;
  readonly receipt?: IdFields | null;
};
type ReportRow = Pick<EvaluationRow, 'caseId' | 'status'> &
  IdFields & {
    readonly code?: unknown;
  };
type Reader = NonNullable<Parameters<typeof readEvalTimeline>[1]>;

const safeCode = (value: unknown) =>
  typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,100}$/.test(value) ? value : null;
const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const logWarning = new Set(['LOG_WRITE_FAILED', 'LOG_CLOSE_FAILED']);
const runtimeStates = ['completed', 'failed', 'cancelled', 'not-run'] as const;
const reportHash = (value: unknown) =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? value : null;
const artifactId = (value: unknown) =>
  typeof value === 'string' && /^artifact:sha256:[0-9a-f]{64}$/.test(value) ? value : null;
const revisionId = (value: unknown) =>
  typeof value === 'string' && /^revision:sha256:[0-9a-f]{64}$/.test(value) ? value : null;

async function summarize(run: FixtureRun | undefined, reader: Reader) {
  const timeline = await readEvalTimeline(run, reader);
  if (!('events' in timeline)) return timeline;
  const { events, ...result } = timeline;
  const toolResults = events.filter((event) => event.type === 'tool_result');
  return {
    ...result,
    fixtureModelProposals: events.filter((event) => event.type === 'model_proposal').length,
    toolResults: {
      total: toolResults.length,
      dispatched: toolResults.filter((event) => event.dispatched === true).length,
      rejected: toolResults.filter((event) => event.status === 'rejected').length,
      failed: toolResults.filter((event) => event.status === 'failed').length,
      unknown: toolResults.filter((event) => event.status === 'unknown').length,
      codes: [
        ...new Set(
          toolResults
            .map((event) => event.code)
            .filter((code): code is string => safeCode(code) !== null)
        )
      ].sort()
    },
    // This is the runtime's last observation before settlement, not a second
    // owner of the final outcome. The runtime return is carried separately.
    preSettlementSeen: result.status === 'available'
  };
}

export async function buildEvalObservation(
  fixture: { readonly cases: readonly FixtureRun[] },
  report: { readonly cases: readonly ReportRow[] },
  read: Reader = readTimeline
) {
  const cases = [];
  for (const row of report.cases) {
    const run = fixture.cases.find((entry) => entry.caseId === row.caseId);
    const evaluation = { status: row.status, code: safeCode(row.code) };
    const runtime = {
      status: runtimeStates.find((status) => status === run?.status) ?? 'unavailable',
      code: safeCode(run?.code),
      runId: isIdentity(run?.runId) ? run.runId : null,
      rootId: isIdentity(run?.rootId) ? run.rootId : null,
      rounds: count(run?.rounds),
      toolsDispatched: count(run?.toolsDispatched),
      logWarnings: (run?.logErrors ?? []).filter(
        (code): code is string => typeof code === 'string' && logWarning.has(code)
      )
    };
    const receipt = run?.receipt;
    const observedReceipt = receipt
      ? {
          artifactId: artifactId(receipt.artifactId),
          revisionId: revisionId(receipt.revisionId),
          sha256: reportHash(receipt.sha256),
          verifiedByHttp:
            row.status === 'passed' &&
            receipt.artifactId === row.artifactId &&
            receipt.revisionId === row.revisionId &&
            receipt.sha256 === row.sha256
        }
      : null;
    cases.push({
      caseId: row.caseId,
      evaluation,
      runtime,
      receipt: observedReceipt,
      timeline: await summarize(run, read)
    });
  }
  return {
    schemaVersion: 'open-etf-eval-observation@1' as const,
    transport: 'local-metadata' as const,
    remoteTelemetry: false as const,
    cases
  };
}
