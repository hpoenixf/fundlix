import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

export function checkFirstPdf(cli, syntheticPdf) {
  mkdirSync('first-pdf');
  const source = 'first-pdf/trusted sample.pdf';
  const config = 'first-pdf/config.json';
  const question = 'first-pdf/question.txt';
  const manifestInput = 'first-pdf/files.json';
  const unexpectedFetch = 'first-pdf/unexpected-fetch';
  copyFileSync(syntheticPdf, source);
  const bytes = readFileSync(source);
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  const originalSha256 = createHash('sha256').update(bytes).digest('hex');
  writeFileSync(manifestInput, JSON.stringify([source]));
  writeFileSync(question, 'What does this fictional fund disclose? Cite the physical page.');
  writeFileSync(
    config,
    JSON.stringify({
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'fixture', protocol: 'fixture@1', model: 'offline' },
      capabilities: ['report', 'pdf'],
      limits: { maxRounds: 20, maxTools: 32, timeoutMs: 300000, model: 24, tool: 40 }
    })
  );
  const preload = './first-pdf/offline.mjs';
  writeFileSync(
    preload,
    `import { writeFileSync } from 'node:fs';
globalThis.fetch = () => { writeFileSync(${JSON.stringify(unexpectedFetch)}, 'attempted'); throw Error('unexpected fetch'); };`
  );
  const project = ['--project', 'first-pdf/project'];
  const runId = ['--run', 'pdf-dry'];
  function run(args, status = 0) {
    const result = spawnSync(process.execPath, ['--import', preload, cli, 'research', ...args], {
      encoding: 'utf8',
      timeout: 20000,
      env: { PATH: process.env.PATH }
    });
    assert.ifError(result.error);
    assert.equal(result.status, status, result.stderr || result.stdout);
    assert.equal(existsSync(unexpectedFetch), false);
    return result;
  }
  run(['project', 'init', ...project, '--config', config]);
  const preview = JSON.parse(run(['project', 'inspect', ...project]).stdout);
  assert.equal(preview.config.gateway.mode, 'fixture');
  assert.equal(preview.config.gateway.provider, 'fixture');
  assert.equal(preview.config.gateway.model, 'offline');
  assert.ok(preview.config.capabilities.includes('pdf'));
  assert.equal(preview.config.limits.model, 24);
  const { manifestSha256 } = JSON.parse(
    run(['source', 'import', ...project, '--files', manifestInput]).stdout
  );
  const list = JSON.parse(run(['source', 'list', ...project, '--manifest', manifestSha256]).stdout);
  assert.equal(list.manifestSha256, manifestSha256);
  assert.equal(list.manifest.files.length, 1);
  assert.equal(list.manifest.files[0].kind, 'pdf');
  assert.equal(list.manifest.files[0].originalSha256, originalSha256);
  run([
    'run',
    'submit',
    ...project,
    ...runId,
    '--question',
    question,
    '--manifest',
    manifestSha256
  ]);
  for (let i = 0; i < 2; i++) {
    const saved = JSON.parse(run(['run', 'inspect', ...project, ...runId]).stdout);
    assert.equal(saved.runId, runId[1]);
    assert.equal(saved.phase, 'ready');
    assert.equal(saved.sourceManifestSha256, manifestSha256);
    assert.equal(saved.run.rootUsage.model, 0);
  }
  assert.match(run(['run', 'report', ...project, ...runId], 1).stderr, /PROJECT_REPORT_NOT_READY/);
  assert.match(
    run(['report', 'serve', ...project, ...runId, '--port', '0'], 1).stderr,
    /PROJECT_REPORT_NOT_READY/
  );
  const after = JSON.parse(run(['run', 'inspect', ...project, ...runId]).stdout);
  assert.equal(after.sourceManifestSha256, manifestSha256);
  assert.equal(after.phase, 'ready');
  assert.equal(after.run.rootUsage.model, 0);
  console.log('Verified one local text PDF and cold Run readback; no model request or answer');
}
