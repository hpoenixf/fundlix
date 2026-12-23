import { buildEvalObservation } from '../../src/evaluation/observation.mts';
import { evaluateRuns } from '../../src/evaluation/evaluate.mts';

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
