import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

// Node 22.23.2 and 24.12.0 emit this diagnostic when loading node:sqlite.
const sqliteWarning =
  /^\(node:\d+\) ExperimentalWarning: SQLite is an experimental feature and might change at any time\n(?:\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)\n)?/m;

function applicationStderr(stderr) {
  return stderr.replace(sqliteWarning, '');
}

export function assertJsonError(stderr, kind) {
  const lines = applicationStderr(stderr).split('\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[1], '');
  const error = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(error), ['schema', 'kind', 'message']);
  assert.equal(error.schema, 'fundlix-cli-error@1');
  assert.equal(error.kind, kind);
  assert.equal(typeof error.message, 'string');
}

export function checkErrors(cli, row) {
  const missing = '00000000-0000-0000-0000-000000000000';
  const privatePath = 'private-fixture/do-not-print/Bearer sk-not-a-credential';
  const run = (...args) =>
    spawnSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
      timeout: 10000,
      env: {}
    });
  function failure(args, status, kind) {
    const result = run(...args, '--json');
    assert.equal(result.status, status, result.stderr);
    assert.equal(result.stdout, '');
    assertJsonError(result.stderr, kind);
    assert.doesNotMatch(
      result.stderr,
      /private-fixture|Bearer|sk-not-a-credential|ENOENT|report\.json/
    );
  }

  for (const args of [
    ['init'],
    ['ask', '--project', privatePath],
    [
      'ask',
      '--project',
      privatePath,
      '--run',
      'refused',
      '--question',
      '-',
      '--key-stdin',
      '--approve-provider',
      '--approve-data',
      '--approve-cost'
    ],
    ['runs'],
    ['report', '--project', privatePath],
    ['data', privatePath, 'extra'],
    ['read'],
    ['read', privatePath],
    ['export', missing, 'nav', '1'],
    ['export', privatePath, 'nav', '1', '1'],
    ['export', row.runId, 'NAV?', '1', '1'],
    ['export', row.runId, 'a'.repeat(65), '1', '1'],
    ['export', row.runId, 'nav\n', '1', '1'],
    ['export', row.runId, 'nav', '01', '1'],
    ['export', row.runId, 'nav', '1', '0'],
    ['export', row.runId, 'nav', '1', '1\n'],
    // Reject invalid metadata before trying to open either kind of Run.
    ['export', missing, 'nav', '0', '1'],
    ['export', 'missing', 'nav', '1', '1.0', '--project', privatePath],
    ['export', 'first', 'nav', '01', '1', '--project', 'local-project'],
    ['doctor', privatePath]
  ]) {
    failure(args, 2, 'invalid_usage');
  }
  for (const args of [
    ['data', privatePath],
    ['read', missing],
    ['export', missing, 'nav', '1', '1'],
    ['report', '--project', privatePath, '--run', 'missing'],
    ['report', '--project', 'local-project', '--run', 'missing'],
    ['runs', '--project', privatePath]
  ]) {
    failure(args, 1, 'execution_failed');
  }

  // This fixture belongs to the disposable package smoke directory, not the
  // saved Data observation passed in by the caller. Never truncate an answer.
  for (const [last, original] of [
    ['1', 'x'.repeat(50_000)],
    ['2', 'x'.repeat(50_001)],
    ['3', '\ud800']
  ]) {
    const runId = '00000000-0000-4000-8000-00000000000' + last;
    const directory = 'runs/' + runId;
    mkdirSync(directory, { recursive: true });
    const fixture = {
      schema: 'fundlix-cli-observation@1',
      runId,
      synthetic: true,
      answer: original
    };
    writeFileSync(directory + '/report.json', JSON.stringify(fixture), { flag: 'wx' });
    const args = ['export', runId, 'nav', '1', '1'];
    if (last === '1') {
      const result = run(...args, '--json');
      assert.equal(result.status, 0, result.stderr);
      assert.equal(JSON.parse(result.stdout).answers[0].answer, original);
    } else {
      failure(args, 1, 'execution_failed');
      assert.equal(run(...args).status, 1);
    }
    const saved = run('read', runId);
    assert.equal(saved.status, 0, saved.stderr);
    assert.deepEqual(JSON.parse(saved.stdout), fixture);
  }

  // Reproduce the ordinary Node warning on runtimes where SQLite is stable.
  const preload =
    'data:text/javascript,' +
    encodeURIComponent(
      "process.emitWarning('SQLite is an experimental feature and might change at any time', 'ExperimentalWarning')"
    );
  const warned = spawnSync(
    process.execPath,
    ['--import', preload, cli, 'doctor', 'extra', '--json'],
    { encoding: 'utf8', timeout: 10000, env: {} }
  );
  assert.equal(warned.status, 2);
  assert.equal(warned.stdout, '');
  assert.match(warned.stderr, sqliteWarning);
  assertJsonError(warned.stderr, 'invalid_usage');
  assert.throws(() => assertJsonError(warned.stderr + 'unexpected diagnostic\n', 'invalid_usage'));
  assert.throws(() =>
    assertJsonError(warned.stderr + applicationStderr(warned.stderr), 'invalid_usage')
  );

  assert.equal(run('read').status, 1);
  assert.equal(run('read').stderr, 'Usage: fundlix read RUN_ID\n');
  assert.match(run('read', missing).stderr, /ENOENT/);
  const nativeArgs = ['research', 'project', 'inspect', '--project', '.', '--json'];
  const native = run(...nativeArgs);
  assert.equal(native.status, 1);
  assert.equal(JSON.parse(native.stderr).error, 'CLI_UNKNOWN_OPTION');
  const demo = run('demo', '--live', '--json');
  assert.equal(demo.status, 2);
  assert.match(demo.stderr, /^LIVE_BLOCKED:/);

  for (const args of [
    ['doctor'],
    ['read', row.runId],
    ['export', row.runId, 'nav', '1', '1'],
    ['runs', '--project', 'local-project'],
    ['report', '--project', 'local-project', '--run', 'first']
  ]) {
    const plain = run(...args);
    const json = run(...args, '--json');
    assert.equal(plain.status, 0, plain.stderr);
    assert.equal(json.status, 0, json.stderr);
    assert.equal(applicationStderr(plain.stderr), '');
    assert.equal(applicationStderr(json.stderr), '');
    assert.equal(json.stdout, plain.stdout);
  }
}
