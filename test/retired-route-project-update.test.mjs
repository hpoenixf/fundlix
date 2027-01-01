import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  OPENAI_ASTRA_TEXT_MODEL,
  OPENAI_RESPONSES_ENDPOINT,
  OPENAI_RESPONSES_MODEL,
  OWNER_OPENAI_PRIMARY_PROFILE
} from '../src/providers/openai-responses.mts';
import {
  createResearchProject,
  inspectResearchCapacity,
  inspectResearchProject,
  submitResearchTask,
  workResearchTask
} from '../src/research-project/project.mts';
import { retireResponsesRoute } from './helpers/retired-responses-route.mjs';

const oldModel = 'gpt-5.4-mini-2026-03-17';
const oldConfig = {
  schemaVersion: 'research-project@1',
  gateway: {
    mode: 'live',
    provider: 'openai-direct',
    protocol: 'responses',
    endpoint: OPENAI_RESPONSES_ENDPOINT,
    model: oldModel,
    apiKeyEnv: 'ETF_OPENAI_API_KEY',
    maxOutputTokens: 256
  },
  openAIResponsesProfile: 'text-only-pinned@1',
  capabilities: ['report'],
  limits: { maxRounds: 1, model: 1, maxTools: 1, tool: 1, timeoutMs: 15000 }
};
const nextConfig = {
  ...oldConfig,
  gateway: { ...oldConfig.gateway, model: OPENAI_ASTRA_TEXT_MODEL },
  openAIResponsesProfile: 'text-only-astra@1'
};
const otherConfig = {
  schemaVersion: 'research-project@1',
  gateway: {
    mode: 'live',
    provider: 'synthetic-next',
    protocol: 'chat-completions',
    endpoint: 'https://synthetic.invalid/v1/chat/completions',
    model: 'synthetic-current',
    apiKeyEnv: 'SYNTHETIC_NEXT_KEY'
  },
  capabilities: ['report']
};
const question = 'Explain the distinction between a premise and a conclusion.';
const answer = 'A synthetic original answer.';
const fakeKey = 'synthetic-only-placeholder-not-a-credential';
const approval = { providerApproved: true, dataApproved: true, costApproved: true };
const exec = promisify(execFile);
const local = {
  skip: process.env.OPEN_ETF_AGENT_RUNTIME_STORE === 'postgres' && 'SQLite project fixture'
};
const guard = retireResponsesRoute(oldModel);

async function fixture(t) {
  await mkdir('test-output', { recursive: true });
  const dir = await mkdtemp(resolve('test-output/retired-project-update-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const projectDir = join(dir, 'project');
  const project = await createResearchProject({ directory: projectDir, config: oldConfig });
  const questionFile = join(dir, 'question.txt');
  const configFile = join(dir, 'updated.json');
  await writeFile(questionFile, question);
  const task = (runId) => ({
    projectDir,
    runId,
    question,
    sourceManifestSha256: null,
    authorization: approval
  });
  async function retired(...args) {
    try {
      const result = await exec(
        process.execPath,
        ['--import', guard, 'src/research-cli.mjs', ...args],
        { env: {}, timeout: 30000 }
      );
      return { code: 0, ...result };
    } catch (e) {
      return { code: e.code, stdout: e.stdout, stderr: e.stderr };
    }
  }
  async function update(config, hash = project.configSha256) {
    await writeFile(configFile, JSON.stringify(config));
    return retired(
      'project',
      'update',
      '--project',
      projectDir,
      '--config',
      configFile,
      '--expected-config',
      hash
    );
  }
  const run = (runId) => ['--project', projectDir, '--run', runId];
  return { dir, projectDir, project, task, run, questionFile, retired, update };
}

function rejects(result, code) {
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stderr, new RegExp(code));
}

async function unchangedInitial(f, original, names) {
  assert.deepEqual(await readFile(join(f.projectDir, 'project.json')), original);
  await assert.rejects(readFile(join(f.projectDir, 'config-current.json')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(f.projectDir, 'config-update.lock')), { code: 'ENOENT' });
  assert.deepEqual((await readdir(join(f.projectDir, 'admission-owners'))).sort(), names);
}

function submission(f, runId, approved) {
  return [
    'run',
    'submit',
    ...f.run(runId),
    '--question',
    f.questionFile,
    '--manifest',
    'none',
    ...(approved ? ['--approve-provider', '--approve-data', '--approve-cost'] : [])
  ];
}

test(
  'authorized explicit CAS update after retirement preserves old originals and admits only the new route',
  local,
  async (t) => {
    const f = await fixture(t);
    for (const runId of ['completed-old', 'pending-old']) await submitResearchTask(f.task(runId));
    let originalCalls = 0;
    const worked = await workResearchTask({
      projectDir: f.projectDir,
      runId: 'completed-old',
      apiKey: fakeKey,
      fetchImpl: async (url, init) => {
        originalCalls++;
        assert.equal(String(url), oldConfig.gateway.endpoint);
        assert.equal(JSON.parse(init.body).model, oldModel);
        return Response.json({
          object: 'response',
          model: oldModel,
          status: 'completed',
          output: [
            {
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: answer }]
            }
          ],
          usage: { input_tokens: 9, output_tokens: 5, total_tokens: 14 }
        });
      }
    });
    assert.equal(worked.run.status, 'completed');
    assert.equal(originalCalls, 1);
    const oldProject = await readFile(join(f.projectDir, 'project.json'));
    const beforeTask = await readFile(join(f.projectDir, 'tasks', 'completed-old.json'));
    const pendingTask = await readFile(join(f.projectDir, 'tasks', 'pending-old.json'));
    const oldCapacity = await inspectResearchCapacity({
      projectDir: f.projectDir,
      runId: 'completed-old'
    });
    const beforeReport = await f.retired('run', 'report', ...f.run('completed-old'));
    assert.equal(beforeReport.code, 0, beforeReport.stderr);
    assert.equal(JSON.parse(beforeReport.stdout).answer.text, answer);
    rejects(
      await f.retired('project', 'inspect', '--project', f.projectDir),
      'PROJECT_OPENAI_RESPONSES_CONFIG'
    );
    rejects(
      await f.retired(...submission(f, 'blocked-before-migration', true)),
      'PROJECT_OPENAI_RESPONSES_CONFIG'
    );
    await assert.rejects(readFile(join(f.projectDir, 'tasks', 'blocked-before-migration.json')), {
      code: 'ENOENT'
    });

    const migrated = await f.update(nextConfig);
    assert.equal(migrated.code, 0, migrated.stderr);
    const current = JSON.parse(migrated.stdout);
    assert.equal(current.projectId, f.project.projectId);
    assert.notEqual(current.configSha256, f.project.configSha256);
    assert.equal(current.config.gateway.model, OPENAI_ASTRA_TEXT_MODEL);
    const currentRecord = await f.retired('project', 'inspect', '--project', f.projectDir);
    assert.equal(currentRecord.code, 0, currentRecord.stderr);
    assert.deepEqual(JSON.parse(currentRecord.stdout), current);
    assert.deepEqual(await readFile(join(f.projectDir, 'project.json')), oldProject);
    assert.deepEqual(await readFile(join(f.projectDir, 'tasks', 'completed-old.json')), beforeTask);
    assert.deepEqual(await readFile(join(f.projectDir, 'tasks', 'pending-old.json')), pendingTask);
    assert.deepEqual(await readdir(join(f.projectDir, 'admission-owners')), [
      oldCapacity.groupId + '.json'
    ]);
    assert.deepEqual(
      JSON.parse((await f.retired('run', 'report', ...f.run('completed-old'))).stdout),
      JSON.parse(beforeReport.stdout)
    );
    rejects(
      await f.retired('run', 'work', ...f.run('pending-old')),
      'PROJECT_OPENAI_RESPONSES_CONFIG'
    );
    assert.deepEqual(await readFile(join(f.projectDir, 'tasks', 'pending-old.json')), pendingTask);
    assert.deepEqual(
      (await inspectResearchCapacity({ projectDir: f.projectDir, runId: 'pending-old' })).requests,
      []
    );
    rejects(
      await f.retired(...submission(f, 'without-new-approval', false)),
      'PROJECT_LIVE_APPROVAL_REQUIRED'
    );
    await assert.rejects(readFile(join(f.projectDir, 'tasks', 'without-new-approval.json')), {
      code: 'ENOENT'
    });
    const fresh = await f.retired(...submission(f, 'fresh', true));
    assert.equal(fresh.code, 0, fresh.stderr);
    const frozen = JSON.parse(
      await readFile(join(f.projectDir, 'tasks', 'fresh.json'), 'utf8')
    ).definition;
    assert.equal(frozen.config.gateway.model, OPENAI_ASTRA_TEXT_MODEL);
    assert.deepEqual(frozen.authorization, approval);
    assert.equal(frozen.admission.groupId, oldCapacity.groupId);
    rejects(await f.retired('run', 'work', ...f.run('fresh')), 'CLI_API_KEY_ENV_REQUIRED');
    assert.equal(
      (await inspectResearchCapacity({ projectDir: f.projectDir, runId: 'fresh' })).requests.length,
      0
    );
    assert.deepEqual(
      await inspectResearchCapacity({ projectDir: f.projectDir, runId: 'completed-old' }),
      oldCapacity
    );
    const { stdout } = await exec(
      process.execPath,
      [
        '--import',
        guard,
        '--input-type=module',
        '-e',
        `
    import assert from 'node:assert/strict';
    import { workResearchTask } from './src/research-project/project.mts';
    let calls = 0;
    const model = ${JSON.stringify(OPENAI_ASTRA_TEXT_MODEL)};
    const result = await workResearchTask({projectDir: ${JSON.stringify(f.projectDir)}, runId:'fresh', apiKey:${JSON.stringify(fakeKey)}, fetchImpl: async (url,init)=>{
      calls++;
      assert.equal(String(url), ${JSON.stringify(OPENAI_RESPONSES_ENDPOINT)});
      assert.equal(JSON.parse(init.body).model, model);
      return Response.json({object:'response',model,status:'completed',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Synthetic new answer.'}]}],usage:{input_tokens:9,output_tokens:5,total_tokens:14}});
    }});
    assert.equal(result.run.status,'completed');
    assert.equal(calls,1);
    process.stdout.write('new-route-only');
  `
      ],
      { env: {}, timeout: 30000 }
    );
    assert.equal(stdout, 'new-route-only');
    assert.equal(originalCalls, 1);
    assert.deepEqual(
      await inspectResearchCapacity({ projectDir: f.projectDir, runId: 'completed-old' }),
      oldCapacity
    );
    assert.deepEqual(
      JSON.parse((await f.retired('run', 'report', ...f.run('completed-old'))).stdout),
      JSON.parse(beforeReport.stdout)
    );
  }
);

test(
  'retired previous metadata cannot bypass CAS, owner profile, identity or capacity protection',
  local,
  async (t) => {
    const f = await fixture(t);
    const original = await readFile(join(f.projectDir, 'project.json'));
    const names = (await readdir(join(f.projectDir, 'admission-owners'))).sort();
    assert.equal(names.length, 1);
    rejects(await f.update(oldConfig), 'PROJECT_OPENAI_RESPONSES_CONFIG');
    await unchangedInitial(f, original, names);
    rejects(await f.update(nextConfig, 'a'.repeat(64)), 'PROJECT_CONFIG_CONFLICT');
    await unchangedInitial(f, original, names);
    const ownerTarget = {
      ...oldConfig,
      gateway: { ...oldConfig.gateway, model: OPENAI_RESPONSES_MODEL },
      openAIResponsesProfile: OWNER_OPENAI_PRIMARY_PROFILE
    };
    rejects(await f.update(ownerTarget), 'PROJECT_OWNER_OPENAI_MIGRATION_REQUIRED');
    await unchangedInitial(f, original, names);
    const lock = join(f.projectDir, 'config-update.lock');
    await writeFile(lock, 'synthetic held lock', { mode: 0o600 });
    try {
      rejects(await f.update(nextConfig), 'PROJECT_CONFIG_UPDATE_BUSY');
      assert.equal(await readFile(lock, 'utf8'), 'synthetic held lock');
    } finally {
      await rm(lock);
    }
    await unchangedInitial(f, original, names);
    const currentPath = join(f.projectDir, 'config-current.json');
    const foreign = { ...f.project, projectId: 'not-the-original' };
    await writeFile(currentPath, JSON.stringify(foreign));
    try {
      rejects(await f.update(nextConfig), 'PROJECT_CONFIG_CHANGED');
      assert.deepEqual(JSON.parse(await readFile(currentPath, 'utf8')), foreign);
    } finally {
      await rm(currentPath);
    }
    await unchangedInitial(f, original, names);
    const registration = join(f.projectDir, 'admission-owners', names[0]);
    const owner = join(f.projectDir, 'admission', names[0].slice(0, -5));
    const preservedRegistration = join(f.dir, 'held-registration');
    const preservedOwner = join(f.dir, 'held-owner');
    await rename(registration, preservedRegistration);
    await rename(owner, preservedOwner);
    try {
      rejects(await f.update(nextConfig), 'PROJECT_CAPACITY_OWNER_MISSING');
      await assert.rejects(readFile(registration), { code: 'ENOENT' });
      assert.deepEqual(await readdir(join(f.projectDir, 'admission')), []);
    } finally {
      await rename(preservedOwner, owner);
      await rename(preservedRegistration, registration);
    }
    await unchangedInitial(f, original, names);

    const next = await f.update(otherConfig);
    assert.equal(next.code, 0, next.stderr);
    const current = JSON.parse(next.stdout);
    assert.equal(current.projectId, f.project.projectId);
    assert.deepEqual(current.config.gateway, otherConfig.gateway);
    const after = (await readdir(join(f.projectDir, 'admission-owners'))).sort();
    assert.equal(after.length, 2);
    assert.ok(names.every((name) => after.includes(name)));
    const revisions = (await readdir(join(f.projectDir, 'config-revisions'))).sort();
    assert.equal(revisions.length, 2);
    assert.deepEqual(await readFile(join(f.projectDir, 'project.json')), original);
    rejects(await f.update(otherConfig), 'PROJECT_CONFIG_CONFLICT');
    const again = await f.update(otherConfig, current.configSha256);
    assert.equal(again.code, 0, again.stderr);
    assert.deepEqual(JSON.parse(again.stdout), current);
    assert.deepEqual((await readdir(join(f.projectDir, 'admission-owners'))).sort(), after);
    assert.deepEqual((await readdir(join(f.projectDir, 'config-revisions'))).sort(), revisions);
    assert.equal(
      (await inspectResearchProject({ projectDir: f.projectDir })).configSha256,
      current.configSha256
    );
  }
);
