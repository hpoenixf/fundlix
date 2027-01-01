// Publish an opt-in original to the local, pre-bound Fundlix Eval batch. Never grade or call a model.
import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { publishImmutable, safeDirectory } from '../storage/files.mts';
import { readProjectJson } from './project-json.mts';
import { object, hex } from './record-shape.mts';
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
function reject(code: string): never {
  throw Object.assign(new Error(code), { code });
}
type Binding = {
  caseId: string;
  caseVersion: string;
  runId: string;
  promptSha256: string;
  rubricVersion: string;
  report: null;
};
const exact = (value: unknown, fields: readonly string[]): value is Record<string, unknown> =>
  object(value) &&
  Object.keys(value).length === fields.length &&
  fields.every((field) => Object.hasOwn(value, field));
const validVersion = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() === value && /^[1-9][0-9]{0,39}$/u.test(value);
// The optional local manifest@1 transport describes an already-bound
// original, not an Agent-defined scoring rule. Eval owns the casebook,
// supported scoring semantics, capture fingerprints and release eligibility.
function binding(value: unknown): value is Binding {
  return (
    exact(value, ['caseId', 'caseVersion', 'rubricVersion', 'runId', 'promptSha256', 'report']) &&
    typeof value.caseId === 'string' &&
    value.caseId.trim() === value.caseId &&
    /^[a-z][a-z0-9-]{0,63}$/u.test(value.caseId) &&
    typeof value.runId === 'string' &&
    value.runId.trim() === value.runId &&
    /^[a-z0-9][a-z0-9._:-]{0,127}$/u.test(value.runId) &&
    validVersion(value.caseVersion) &&
    validVersion(value.rubricVersion) &&
    hex(value.promptSha256) &&
    value.promptSha256.length === 64 &&
    value.report === null
  );
}
export async function handoffOriginal(
  batch: string,
  runId: string,
  question: string,
  output: unknown,
  redact: (s: string) => string
) {
  if (
    !output ||
    typeof output !== 'object' ||
    !('kind' in output) ||
    output.kind !== 'published-answer' ||
    !('status' in output) ||
    output.status !== 'completed' ||
    !('publicationStatus' in output) ||
    output.publicationStatus !== 'published' ||
    !('runId' in output) ||
    output.runId !== runId
  )
    return;
  const dir = await safeDirectory(batch),
    reports = await safeDirectory(join(dir, 'reports'));
  for (const d of [dir, reports]) {
    const attrs = await stat(d);
    if ((attrs.mode & 0o077) !== 0 || (process.getuid && attrs.uid !== process.getuid()))
      reject('CLI_EVAL_BATCH_NOT_PRIVATE');
  }
  const manifest = await readProjectJson<unknown>(join(dir, 'manifest.json'), 65536, {
    rejectDuplicateKeys: true
  });
  if (
    !exact(manifest, ['schema', 'sourceType', 'cases']) ||
    manifest.schema !== 'fundlix-cli-report-manifest@1' ||
    manifest.sourceType !== 'operator-capture' ||
    !Array.isArray(manifest.cases) ||
    manifest.cases.length < 1 ||
    manifest.cases.length > 200
  )
    reject('CLI_EVAL_BATCH_INVALID');
  const rows = manifest.cases.filter((r) => object(r) && r.runId === runId);
  if (rows.length !== 1) reject('CLI_EVAL_RUN_NOT_BOUND');
  const row = rows[0];
  if (!binding(row) || row.promptSha256 !== digest(question)) reject('CLI_EVAL_QUESTION_NOT_BOUND');
  // A pre-bound local batch has one unique destination and Run per case.
  // Do not write into any directory with an ambiguous or malformed binding,
  // even when the selected row alone would have been safe.
  if (
    !manifest.cases.every(binding) ||
    new Set(manifest.cases.map((r) => r.caseId)).size !== manifest.cases.length ||
    new Set(manifest.cases.map((r) => r.runId)).size !== manifest.cases.length
  )
    reject('CLI_EVAL_BATCH_INVALID');
  const file = row.caseId + '.report.json',
    text = JSON.stringify(output) + '\n';
  if (Buffer.byteLength(text) > 2 * 1024 * 1024 || redact(text) !== text)
    reject('CLI_EVAL_REPORT_NOT_EXPORTABLE');
  try {
    await publishImmutable(reports, file, text);
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'EEXIST') throw e;
    if (
      !isDeepStrictEqual(
        await readProjectJson(join(reports, file), undefined, { rejectDuplicateKeys: true }),
        JSON.parse(text)
      )
    )
      reject('CLI_EVAL_ORIGINAL_CONFLICT');
  }
}
