import { buildEvalObservation } from '../../src/evaluation/observation.mts';
import { evaluateRuns } from '../../src/evaluation/evaluate.mts';
import {
  readEvalTimeline,
  inspectReplayToolResults,
  inspectReplayTiming
} from '../../src/evaluation/run-timeline.mts';

const result = await evaluateRuns({ cases: [] });
const denominator: 4 = result.denominator;
const noModels: 0 = result.modelCalls;
void [denominator, noModels];
const row = result.cases[0];
if (row.status === 'passed') {
  const count: number = row.sourceWindowsVerified;
  void count;
} else {
  // @ts-expect-error Unrun or failed cases have no artifact identity.
  void row.artifactId;
}

const observation = await buildEvalObservation(
  { cases: [{ caseId: 'T1', status: 'not-run' }] },
  { cases: [{ caseId: 'T1', status: 'not-run' }] }
);
const schema: 'open-etf-eval-observation@1' = observation.schemaVersion;
const localOnly: false = observation.remoteTelemetry;
void [schema, localOnly];
// @ts-expect-error A fixture must have an array of case rows.
void buildEvalObservation({ cases: 'T1' }, { cases: [] });
// @ts-expect-error An evaluation must have an array of verdict rows.
void buildEvalObservation({ cases: [] }, { cases: 'passed' });
// @ts-expect-error The observation uses the original HTTP evaluation vocabulary.
void buildEvalObservation({ cases: [] }, { cases: [{ caseId: 'T1', status: 'completed' }] });

const timeline = await readEvalTimeline({ status: 'not-run' });
const tools = inspectReplayToolResults(timeline);
const toolStatus: 'unavailable' | 'partial' | 'issues' | 'verified' = tools.status;
if (tools.counts) {
  const dispatched: number = tools.counts.dispatched;
  // @ts-expect-error Tool counts have exact field names; a typo must not create a new bucket.
  void tools.counts.dispatced;
  void dispatched;
}
const timing = inspectReplayTiming(undefined, timeline);
const timingStatus: 'wall-clock' | 'recorded-steps' | 'unavailable' = timing.status;
const steps: 'complete' | 'partial' | 'unavailable' = timing.stepCoverage;
const elapsed: number | null = timing.modelMs;
// @ts-expect-error Missing recorded time is not zero or a verified number.
const measured: number = timing.wallMs;
void [toolStatus, timingStatus, steps, elapsed, measured];
// @ts-expect-error Replay cannot promote an invented timeline status into verified evidence.
void inspectReplayToolResults({ status: 'verified', events: [] });
const malformedDuration = {
  status: 'available' as const,
  events: [{ type: 'tool_result', durationMs: '10' }]
};
// @ts-expect-error Original timeline durations are numbers after the original reader's validation.
void inspectReplayTiming(0, malformedDuration);
