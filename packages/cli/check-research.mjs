import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { assertJsonError } from './check-errors.mjs';

// Exercise the installed bin across separate processes. No ambient model key or
// database configuration is inherited. All fetch calls are intercepted.
export function checkResearch(cli) {
  const question = 'What is a unit NAV? 单位净值是什么？';
  const answer = 'A synthetic test answer.';
  const privateDiagnostic = 'fixture provider details must not be printed';
  const key = 'fixture-only-value-not-a-credential';
  const controlAnswer = 'Synthetic\fanswer with a control character.';
  writeFileSync(
    'transport.mjs',
    `
    import { appendFileSync } from 'node:fs';
    import assert from 'node:assert/strict';
    globalThis.fetch = async (url, req) => {
      appendFileSync('calls.txt','1');
      assert.equal(String(url),'https://api.openai.com/v1/responses');
      assert(req.body.includes(${JSON.stringify(question)}));
      assert(!req.body.includes(${JSON.stringify(key)}));
      if (process.argv.includes('refused-plain') || process.argv.includes('refused-json'))
        return Response.json({message:${JSON.stringify(privateDiagnostic)}}, {status:401});
      return Response.json({object:'response',status:'completed',model:JSON.parse(req.body).model,
        output:[{type:'message',status:'completed',role:'assistant',
          content:[{type:'output_text',text:process.argv.includes('control-answer')
            ? ${JSON.stringify(controlAnswer)} : ${JSON.stringify(answer)}}]}],
        usage:{input_tokens:9,output_tokens:5,total_tokens:14}});
    };
  `
  );
  function invokeRaw(args, input, credential) {
    return spawnSync(process.execPath, ['--import', './transport.mjs', cli, ...args], {
      input,
      encoding: 'utf8',
      timeout: 20000,
      env: { PATH: process.env.PATH, ...(credential ? { ETF_OPENAI_API_KEY: credential } : {}) }
    });
  }
  function invoke(args, input = '', expected = 0, credential = key) {
    const r = invokeRaw(args, input, credential);
    assert.equal(r.status, expected, r.stderr || r.stdout);
    assert(!(r.stderr + r.stdout).includes(key));
    if (expected) {
      assert.equal(r.stdout, '');
      return r.stderr;
    }
    return JSON.parse(r.stdout);
  }
  const project = ['--project', 'local-project'];
  const id = ['--run', 'first'];
  const approvals = ['--approve-provider', '--approve-data', '--approve-cost'];
  const ask = ['ask', ...project, ...id, '--question', '-', ...approvals];
  invoke(['init', ...project]);
  for (const flag of approvals)
    assert.match(
      invoke(
        ask.filter((x) => x !== flag),
        question,
        1
      ),
      /CLI_REQUIRED_OPTION/
    );
  assert.match(invoke(ask, question, 1, null), /CLI_API_KEY_ENV_REQUIRED/);
  assert.match(invoke([...ask, '--key-stdin'], key, 1, null), /CLI_QUESTION_FILE_REQUIRED/);
  assert.match(invoke(ask, key, 1), /CLI_API_KEY_IN_QUESTION/);
  assert.match(invoke(ask, ' '.repeat(16001), 1), /CLI_UNSAFE_TEXT_FILE/);
  assert.match(invoke(ask, Buffer.from([255]), 1), /CLI_INVALID_UTF8/);
  assert.match(invoke(ask, '  ', 1), /CLI_EMPTY_OR_BINARY_TEXT/);
  assert.deepEqual(invoke(['runs', ...project]), { runIds: [] });
  assert(!existsSync('calls.txt'));
  const result = invoke([...ask, '--json'], question);
  assert.equal(result.output.answer.text, answer);
  assert.match(invoke(ask, question, 1), /PROJECT_RUN_ID_IN_USE/);
  assert.deepEqual(invoke(['runs', ...project]), { runIds: ['first'] });
  const saved = invoke(['report', ...project, ...id], '', 0, null);
  assert.equal(saved.answer.sha256, result.output.answer.sha256);
  const textReport = ['report', ...project, ...id, '--text'];
  for (const args of [textReport, [...textReport, '--json']]) {
    const reopened = invokeRaw(args, '', null);
    assert.ifError(reopened.error);
    assert.equal(reopened.status, 0, reopened.stderr);
    assert.equal(reopened.stdout, saved.answer.text + '\n');
  }
  const mixed = ['report', ...project, ...id, '--eval-batch', 'not-created', '--text', '--json'];
  assertJsonError(invoke(mixed, '', 2, null), 'invalid_usage');
  assert(!existsSync('not-created'));
  const missing = ['report', ...project, '--run', 'missing', '--text'];
  assert.match(invoke(missing, '', 1, null), /Run fundlix report without --text/);
  assertJsonError(invoke([...missing, '--json'], '', 1, null), 'execution_failed');
  const pendingProject = ['--project', 'pending-project'];
  writeFileSync('pending-question.txt', question);
  writeFileSync(
    'pending-config.json',
    JSON.stringify({
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'fixture', protocol: 'fixture@1', model: 'offline' },
      capabilities: ['report'],
      limits: { maxRounds: 4, maxTools: 8, timeoutMs: 15000, model: 4, tool: 8 }
    })
  );
  invoke(['init', ...pendingProject, '--config', 'pending-config.json'], '', 0, null);
  writeFileSync('pending-source.txt', 'One synthetic source for a Run that is not yet worked.');
  writeFileSync('pending-source-list.json', JSON.stringify(['pending-source.txt']));
  const { manifestSha256 } = invoke(
    ['research', 'source', 'import', ...pendingProject, '--files', 'pending-source-list.json'],
    '',
    0,
    null
  );
  invoke(
    [
      'research',
      'run',
      'submit',
      ...pendingProject,
      '--run',
      'pending',
      '--question',
      'pending-question.txt',
      '--manifest',
      manifestSha256
    ],
    '',
    0,
    null
  );
  assert.match(
    invoke(['report', ...pendingProject, '--run', 'pending', '--text'], '', 1, null),
    /No verified original answer/
  );
  const exported = invoke(['export', 'first', 'nav-definition', '1', '1', ...project], '', 0, null);
  assert.equal(exported.answers[0].answer, saved.answer.text);
  invoke(['export', 'unknown', 'nav-definition', '1', '1', ...project], '', 1, null);
  assert.equal(readFileSync('calls.txt', 'utf8'), '1');
  for (const run of ['refused-plain', 'refused-json']) {
    const refusedProject = ['--project', 'project-' + run];
    invoke(['init', ...refusedProject], '', 0, null);
    const args = ['ask', ...refusedProject, '--run', run, '--question', '-', ...approvals];
    if (run === 'refused-json') args.push('--json');
    const rejected = invokeRaw(args, question, key);
    assert.ifError(rejected.error);
    assert.equal(rejected.status, 1);
    assert(!rejected.stderr.includes(privateDiagnostic));
    assert(!rejected.stderr.includes(key));
    if (run === 'refused-json') {
      assert.equal(rejected.stdout, '');
      assertJsonError(rejected.stderr, 'execution_failed');
    } else {
      const status = JSON.parse(rejected.stdout);
      assert.equal(status.runId, run);
      assert.notEqual(status.run.status, 'completed');
    }
  }
  assert.equal(readFileSync('calls.txt', 'utf8'), '111');
  const controlId = ['--run', 'control-answer'];
  invoke(['ask', ...project, ...controlId, '--question', '-', ...approvals], question);
  const controlReport = ['report', ...project, ...controlId];
  assert.equal(invoke(controlReport, '', 0, null).answer.text, controlAnswer);
  const unsafe = invoke([...controlReport, '--text'], '', 1, null);
  assert.match(unsafe, /control characters/);
  assert(!unsafe.includes(controlAnswer));
  assert.equal(readFileSync('calls.txt', 'utf8'), '1111');
  writeFileSync('research-answers.json', JSON.stringify(exported));
}
