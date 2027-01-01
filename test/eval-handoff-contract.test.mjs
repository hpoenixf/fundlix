import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { handoffOriginal } from '../src/research-project/eval-handoff.mts';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const runId = 'synthetic-original';
const question = 'Which output was recorded?';
const answer = 'the original';
const report = {
  kind: 'published-answer',
  status: 'completed',
  publicationStatus: 'published',
  runId,
  publication: {
    receipt: {
      schemaVersion: 'publication-receipt@1',
      runId,
      rootId: runId,
      blockId: 'answer',
      revision: 1,
      deliveryOrdinal: 1,
      payloadHash: digest(JSON.stringify({ type: 'text', text: answer })),
      bindingHash: digest('synthetic original binding')
    },
    content: { type: 'text', text: answer }
  },
  answer: {
    text: answer,
    bytes: Buffer.byteLength(answer),
    sha256: digest(answer),
    verification: 'at-publication'
  }
};
const redact = (value) => value;
const row = (caseVersion = '1', rubricVersion = '2') => ({
  caseId: 'synthetic-case',
  caseVersion,
  rubricVersion,
  promptSha256: digest(question),
  runId,
  report: null
});
async function batch(t, rows = [row()]) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/eval-handoff-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await chmod(root, 0o700);
  const reports = join(root, 'reports');
  await mkdir(reports, { mode: 0o700 });
  const manifest = {
    schema: 'fundlix-cli-report-manifest@1',
    sourceType: 'operator-capture',
    cases: rows
  };
  const path = join(root, 'manifest.json');
  const put = (value) => writeFile(path, JSON.stringify(value), { mode: 0o600 });
  await put(manifest);
  return {
    root,
    reports,
    manifest,
    path,
    put,
    file: join(reports, rows[0].caseId + '.report.json')
  };
}

test('known local transport accepts distinct opaque version strings, preserving both original and manifest', async (t) => {
  for (const versions of [
    ['1', '2'],
    ['4', '3'],
    ['9'.repeat(40), '1']
  ]) {
    const f = await batch(t, [row(...versions)]);
    const before = await readFile(f.path);
    await handoffOriginal(f.root, runId, question, report, redact);
    const bytes = await readFile(f.file);
    assert.deepEqual(JSON.parse(bytes), report);
    await handoffOriginal(f.root, runId, question, report, redact);
    assert.deepEqual(await readFile(f.file), bytes);
    assert.deepEqual(await readFile(f.path), before);
    await assert.rejects(
      handoffOriginal(
        f.root,
        runId,
        question,
        { ...report, answer: { ...report.answer, text: 'different' } },
        redact
      ),
      { code: 'CLI_EVAL_ORIGINAL_CONFLICT' }
    );
    assert.deepEqual(await readFile(f.file), bytes);
  }
});

test('malformed, stale or ambiguous prepared manifest bindings cannot write an original', async (t) => {
  const f = await batch(t);
  const refuse = async (mutate, code) => {
    const raw = structuredClone(f.manifest);
    mutate(raw);
    await f.put(raw);
    const before = await readFile(f.path);
    await assert.rejects(handoffOriginal(f.root, runId, question, report, redact), { code });
    assert.deepEqual(await readdir(f.reports), []);
    assert.deepEqual(await readFile(f.path), before);
  };
  for (const value of [
    0,
    2,
    null,
    '',
    '0',
    '01',
    '1.0',
    '-1',
    '+2',
    '2\n',
    ' 3',
    '9'.repeat(41),
    ['2']
  ]) {
    for (const field of ['caseVersion', 'rubricVersion'])
      await refuse((m) => (m.cases[0][field] = value), 'CLI_EVAL_QUESTION_NOT_BOUND');
  }
  for (const field of ['caseVersion', 'rubricVersion'])
    await refuse((m) => delete m.cases[0][field], 'CLI_EVAL_QUESTION_NOT_BOUND');
  await refuse((m) => (m.schema = 'fundlix-cli-report-manifest@2'), 'CLI_EVAL_BATCH_INVALID');
  await refuse((m) => (m.sourceType = 'synthetic-fixture'), 'CLI_EVAL_BATCH_INVALID');
  await refuse((m) => (m.cases = []), 'CLI_EVAL_BATCH_INVALID');
  await refuse((m) => (m.cases[0].caseId = '../foreign'), 'CLI_EVAL_QUESTION_NOT_BOUND');
  await refuse((m) => (m.cases[0].report = 'reports/foreign.json'), 'CLI_EVAL_QUESTION_NOT_BOUND');
  await refuse(
    (m) => (m.cases[0].promptSha256 = digest('other question')),
    'CLI_EVAL_QUESTION_NOT_BOUND'
  );
  await refuse((m) => (m.cases[0].runId = 'foreign-run'), 'CLI_EVAL_RUN_NOT_BOUND');
  await refuse((m) => m.cases.push({ ...row(), caseId: 'other-case' }), 'CLI_EVAL_RUN_NOT_BOUND');
  await refuse((m) => m.cases.push({ ...row(), runId: 'other-run' }), 'CLI_EVAL_BATCH_INVALID');
  await refuse(
    (m) => m.cases.push({ ...row(), caseId: 'other-case', runId: 'other-run', rubricVersion: 3 }),
    'CLI_EVAL_BATCH_INVALID'
  );
  await f.put(f.manifest);
  await assert.rejects(handoffOriginal(f.root, runId, 'another question', report, redact), {
    code: 'CLI_EVAL_QUESTION_NOT_BOUND'
  });
  await assert.rejects(
    handoffOriginal(f.root, runId, question, report, () => '[removed]'),
    { code: 'CLI_EVAL_REPORT_NOT_EXPORTABLE' }
  );
  await handoffOriginal(f.root, runId, question, { ...report, status: 'active' }, redact);
  await handoffOriginal(f.root, runId, question, { ...report, runId: 'foreign-run' }, redact);
  assert.deepEqual(await readdir(f.reports), []);
  if (process.platform !== 'win32') {
    await chmod(f.reports, 0o755);
    await assert.rejects(handoffOriginal(f.root, runId, question, report, redact), {
      code: 'CLI_EVAL_BATCH_NOT_PRIVATE'
    });
    assert.deepEqual(await readdir(f.reports), []);
  }
});

test('prepared manifest refuses duplicate JSON members without rewriting its bytes', async (t) => {
  const f = await batch(t);
  const prepared = JSON.stringify(f.manifest, null, 2);
  for (const raw of [
    prepared.replace(
      '"sourceType": "operator-capture"',
      '"sourceType": "operator-capture", "sourceType": "operator-capture"'
    ),
    prepared.replace('"caseVersion": "1"', '"caseVersion": "1", "case\\u0056ersion": "1"')
  ]) {
    assert.notEqual(raw, prepared);
    await writeFile(f.path, raw);
    const before = await readFile(f.path);
    await assert.rejects(handoffOriginal(f.root, runId, question, report, redact), {
      code: 'PROJECT_JSON_DUPLICATE_KEY'
    });
    assert.deepEqual(await readdir(f.reports), []);
    assert.deepEqual(await readFile(f.path), before);
  }
});

test('identical duplicate member in a saved report is not an idempotent original', async (t) => {
  const f = await batch(t);
  const manifestBytes = await readFile(f.path);
  const plain = JSON.stringify(report);
  const raw = plain.replace(
    '"verification":"at-publication"',
    '"verification":"at-publication","verification":"at-publication"'
  );
  assert.notEqual(raw, plain);
  await writeFile(f.file, raw, { mode: 0o600 });
  const originalBytes = await readFile(f.file);
  await assert.rejects(handoffOriginal(f.root, runId, question, report, redact), {
    code: 'PROJECT_JSON_DUPLICATE_KEY'
  });
  assert.deepEqual(await readFile(f.file), originalBytes);
  assert.deepEqual(await readFile(f.path), manifestBytes);
  assert.deepEqual(await readdir(f.reports), ['synthetic-case.report.json']);
});

test('distinct objects, escaped member spellings and quoted JSON-looking text preserve original bytes', async (t) => {
  const f = await batch(t, [row(), { ...row(), caseId: 'second-case', runId: 'second-run' }]);
  const prepared = JSON.stringify(f.manifest, null, 2).replace(
    '"caseVersion"',
    '"case\\u0056ersion"'
  );
  await writeFile(f.path, prepared + '\n');
  const manifestBytes = await readFile(f.path);
  const text = 'Synthetic text ' + '{"verification":"same"} [] \\ ". '.repeat(1300);
  const original = {
    ...report,
    publication: {
      ...report.publication,
      receipt: {
        ...report.publication.receipt,
        payloadHash: digest(JSON.stringify({ type: 'text', text }))
      },
      content: { type: 'text', text }
    },
    answer: { ...report.answer, text, bytes: Buffer.byteLength(text), sha256: digest(text) }
  };
  await handoffOriginal(f.root, runId, question, original, redact);
  const originalBytes = await readFile(f.file);
  assert.deepEqual(JSON.parse(originalBytes), original);
  await handoffOriginal(f.root, runId, question, original, redact);
  assert.deepEqual(await readFile(f.file), originalBytes);
  assert.deepEqual(await readFile(f.path), manifestBytes);
});

// The Agent always supports the offline transport on its own. This optional
// cross-product check uses the independently provided public Eval source,
// rather than making it a required package, service or release gate.
const evalSource = process.env.FUNDLIX_PREFLIGHT_TEST_EVAL;
test(
  'independent Eval native adapter and scorer keep each frozen rubric interpretation',
  { skip: !evalSource },
  async (t) => {
    const { adaptManifest } = await import(
      pathToFileURL(resolve(evalSource, 'src/native-report-adapter.mjs'))
    );
    const { evaluate } = await import(pathToFileURL(resolve(evalSource, 'src/evaluate.mjs')));
    const both = [];
    for (const [caseVersion, rubricVersion, accepted, expected] of [
      ['1', '2', answer, 'pass'],
      ['4', '3', 'different accepted answer', 'fail']
    ]) {
      const f = await batch(t, [row(caseVersion, rubricVersion)]);
      await handoffOriginal(f.root, runId, question, report, redact);
      const originalBytes = await readFile(f.file);
      const preparedBytes = await readFile(f.path);
      // Eval's reader creates/uses its own native capture manifest.
      const captured = structuredClone(f.manifest);
      captured.cases[0].report = 'reports/synthetic-case.report.json';
      const capture = join(f.root, 'capture.json');
      await writeFile(capture, JSON.stringify(captured));
      const { answerJson, provenanceJson } = await adaptManifest(capture, {
        rejectDuplicateKeys: true
      });
      const answers = JSON.parse(answerJson),
        evidence = JSON.parse(provenanceJson).records[0];
      const book = {
        schema: 'fundlix-eval-cases@1',
        cases: [
          {
            id: 'synthetic-case',
            version: caseVersion,
            prompt: question,
            rubric: {
              version: rubricVersion,
              passPoints: 1,
              lineMatch: 'single-line-optional-terminal-zh-period',
              criteria: [{ id: 'one', label: 'one line', points: 1, acceptedLines: [accepted] }],
              redLines: []
            }
          }
        ]
      };
      const [score] = evaluate(book, answers).results;
      assert.equal(score.verdict, expected);
      assert.equal(score.caseVersion, caseVersion);
      assert.equal(score.rubricVersion, rubricVersion);
      assert.equal(evidence.reportSha256, digest(originalBytes));
      assert.equal(evidence.answerSha256, digest(answer));
      assert.equal(evidence.promptSha256, digest(question));
      assert.equal(evidence.runId, runId);
      assert.deepEqual(await readFile(f.path), preparedBytes);
      assert.deepEqual(await readFile(f.file), originalBytes);
      both.push({ book, answers, originalBytes });
    }
    assert.deepEqual(both[0].originalBytes, both[1].originalBytes);
    assert.throws(
      () => evaluate(both[0].book, both[1].answers),
      /unknown case or version mismatch/i
    );
    assert.throws(
      () => evaluate(both[1].book, both[0].answers),
      /unknown case or version mismatch/i
    );
  }
);
