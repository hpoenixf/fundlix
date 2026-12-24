import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { prepareGuiLiveConfig } from '../src/gui-host/live-config.mts';
import { initializeEmptyDaily } from '../src/gui-host/migrate-daily.mts';
import { inspectOwnerOpenAIPlan } from '../src/gui-host/owner-openai-preflight.mts';
import { accountProjectBasename, startAccountSite } from '../src/account/site.mts';
import {
  createLocalGuiWorkspace,
  startLocalGui,
  startLocalScheduledWorker
} from '../src/gui-host/server.mts';
import {
  OPENAI_ASTRA_TEXT_MODEL,
  OPENAI_RESPONSES_ENDPOINT,
  OPENAI_RESPONSES_MODEL,
  OWNER_OPENAI_PRIMARY_PROFILE
} from '../src/providers/openai-responses.mts';
import {
  createResearchProject,
  inspectResearchProject,
  liveCredentialBinding,
  supportsOwnerFreeform,
  submitResearchTask,
  updateResearchProject
} from '../src/research-project/project.mts';
import {
  composeProjectLocalSources,
  importProjectSources
} from '../src/research-project/sources.mts';
import { runDueScheduledTasks } from '../src/schedule/tasks.mts';
import { openPostgresDailyWatch } from '../src/gui-host/daily-postgres.mts';
import { dailyWatchConfigVersion } from '../src/research-project/project.mts';
import { mockWebNetwork } from './fixtures/web-network.mjs';
import { multiPagePdf } from './fixtures/native-table-pdf.mjs';

const testPostgres = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const key = 'synthetic-do-not-use-as-credential';
const config = {
  ownerOpenAIPrimary: OWNER_OPENAI_PRIMARY_PROFILE,
  gateway: {
    provider: 'openai-direct',
    protocol: 'responses',
    endpoint: OPENAI_RESPONSES_ENDPOINT,
    model: OPENAI_RESPONSES_MODEL,
    apiKeyEnv: 'ETF_OPENAI_API_KEY',
    maxOutputTokens: 1024
  },
  limits: { model: 3, maxRounds: 4 }
};
const noGo = (flags = {}) =>
  new Proxy(
    { ETF_OPENAI_API_KEY: key, ...flags },
    {
      get(target, prop, receiver) {
        assert.notEqual(
          prop,
          'ETF_GUI_PROVIDER_KEY',
          'OpenAI-only launch attempted to read Go key'
        );
        return Reflect.get(target, prop, receiver);
      },
      getOwnPropertyDescriptor(target, prop) {
        assert.notEqual(prop, 'ETF_GUI_PROVIDER_KEY', 'OpenAI-only launch checked Go key presence');
        return Reflect.getOwnPropertyDescriptor(target, prop);
      }
    }
  );
async function fixture(t) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/direct-owner-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, 'project');
}

for (const scenario of [
  { name: 'completed response', failure: null },
  {
    name: 'provider timeout after dispatch',
    failure: new DOMException('fixture timeout', 'TimeoutError')
  },
  { name: 'lost response after dispatch', failure: new TypeError('fixture connection ended') }
])
  test(
    'an approved Watch does not re-dispatch after ' + scenario.name,
    { skip: !testPostgres && 'requires isolated test PostgreSQL', timeout: 30000 },
    async (t) => {
      const dsn = new URL(testPostgres);
      assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(dsn.hostname));
      assert.match(dsn.pathname, /^\/qualification_[a-f0-9]{12}$/);
      const old = Object.fromEntries(
        ['OPEN_ETF_AGENT_RUNTIME_STORE', 'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL'].map((name) => [
          name,
          process.env[name]
        ])
      );
      process.env.OPEN_ETF_AGENT_RUNTIME_STORE = 'postgres';
      process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL = testPostgres;
      const hosts = [];
      t.after(async () => {
        for (const host of hosts.reverse()) await host.close();
        for (const [name, value] of Object.entries(old))
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
      });
      const liveConfig = { ...config, limits: { model: 1, maxRounds: 2 } };
      const env = noGo({
        ETF_GUI_DAILY_AUTORUN: '1',
        ETF_GUI_DAILY_WATCH_RESEARCH_GRANTS: '1'
      });
      const projectDir = await fixture(t);
      const project = await createResearchProject({
        directory: projectDir,
        config: prepareGuiLiveConfig(liveConfig, env).config
      });
      await initializeEmptyDaily(projectDir);
      const start = Date.parse('2030-05-12T08:50:00+08:00');
      const at = start + 10 * 60_000;
      let now = start;
      const dailyClock = () => now;
      const ledger = await openPostgresDailyWatch(
        projectDir,
        { workspace: project.projectId, connectionString: testPostgres },
        false,
        dailyClock
      );
      const watch = await ledger.save(
        { question: 'Explain the synthetic Watch scenario.', localTime: '09:00', enabled: true },
        undefined,
        { configVersion: dailyWatchConfigVersion(await inspectResearchProject({ projectDir })) }
      );
      const origin = 'https://scheduled-research.example.test';
      const calls = [];
      const options = {
        projectDir,
        expectedExistingProjectId: project.projectId,
        liveConfig,
        env,
        dailyClock,
        async fetchImpl(target, init) {
          assert.equal(String(target), OPENAI_RESPONSES_ENDPOINT);
          const body = JSON.parse(init.body);
          assert.equal(body.model, OPENAI_RESPONSES_MODEL);
          calls.push(body);
          // The fixture records admission before rejecting transport. This is not
          // evidence about whether the remote provider ever returned a result.
          if (scenario.failure) throw scenario.failure;
          return Response.json({
            object: 'response',
            model: OPENAI_RESPONSES_MODEL,
            status: 'completed',
            output: [
              {
                type: 'message',
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: 'Synthetic scheduled response.' }]
              }
            ]
          });
        }
      };
      // This fixture directly mounts the trusted, already-authenticated owner handler.
      const web = await createLocalGuiWorkspace({ ...options, processRole: 'web', origin });
      hosts.push(web);
      const server = createServer(web.handle);
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      hosts.push({ close: () => new Promise((resolve) => server.close(resolve)) });
      const send = (phase, body, expect) =>
        new Promise((resolve, reject) => {
          const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
          const req = request(
            {
              hostname: '127.0.0.1',
              port: server.address().port,
              path: '/api/daily-watch/' + watch.id + '/research-grant',
              method: payload ? 'POST' : 'GET',
              headers: {
                Host: new URL(origin).host,
                ...(payload
                  ? {
                      Origin: origin,
                      'Content-Type': 'application/json',
                      'Content-Length': payload.length
                    }
                  : {})
              }
            },
            (res) => {
              const chunks = [];
              res.on('data', (chunk) => chunks.push(chunk));
              res.on('end', () => {
                const result = Buffer.concat(chunks).toString();
                try {
                  if (res.statusCode !== expect) {
                    const code = (() => {
                      try {
                        const value = JSON.parse(result).error;
                        return typeof value === 'string' && /^[A-Z][A-Z_0-9]{0,69}$/.test(value)
                          ? value
                          : 'UNCLASSIFIED';
                      } catch {
                        return 'UNCLASSIFIED';
                      }
                    })();
                    console.log(
                      `fundlix_watch_grant_probe ${phase} ${expect} ${res.statusCode} ${code}`
                    );
                  }
                  assert.equal(res.statusCode, expect);
                  resolve(JSON.parse(result));
                } catch (error) {
                  reject(error);
                }
              });
            }
          );
          req.on('error', reject);
          req.end(payload ?? undefined);
        });
      const { watchRevision, activeGrantId, consentToken } = await send('status', undefined, 200);
      const approve = {
        watchRevision,
        activeGrantId,
        consentToken,
        approval: {
          grantId: 'fixture-worker-grant',
          startsAtMs: start + 1000,
          expiresAtMs: at + 86_400_000 * 2,
          maxCalls: 2
        }
      };
      assert.equal(
        (await send('wrong-consent', { ...approve, consentToken: 'unconfirmed' }, 409)).error,
        'DAILY_SCHEDULED_GRANT_RECONFIRM'
      );
      assert.equal((await send('approve', approve, 200)).activeGrantId, approve.approval.grantId);
      let worker = await startLocalScheduledWorker(options);
      hosts.push(worker);
      now = at;
      await worker.sweepDaily();
      assert.equal(calls.length, 1);
      const [first] = (await ledger.list())[0].history;
      if (scenario.failure)
        assert.ok(
          ['failed', 'unknown'].includes(first.status),
          'missing result must not become a report'
        );
      else assert.equal(first.status, 'completed');
      assert.deepEqual(await ledger.pendingEmail(), []);
      await worker.sweepDaily();
      assert.equal(calls.length, 1, 'another sweep cannot reuse the reserved occurrence');
      await hosts.pop().close();
      worker = await startLocalScheduledWorker(options);
      hosts.push(worker);
      await worker.sweepDaily();
      assert.equal(
        calls.length,
        1,
        'cold restart cannot repeat a dispatch with an unknown outcome'
      );
      assert.deepEqual((await ledger.list())[0].history, [first]);
      assert.deepEqual(await ledger.pendingEmail(), []);
      await send(
        'revoke',
        { watchRevision, activeGrantId: approve.approval.grantId, consentToken, approval: null },
        200
      );
      now = at + 86_400_000;
      await worker.sweepDaily();
      assert.equal(calls.length, 1);
    }
  );

test(
  'native Worker applies the bundled method to labeled briefs without launch flags, not ordinary or paused watches',
  { skip: !testPostgres && 'requires isolated test PostgreSQL', timeout: 45000 },
  async (t) => {
    const dsn = new URL(testPostgres);
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(dsn.hostname));
    assert.match(dsn.pathname, /^\/qualification_[a-f0-9]{12}$/);
    const old = Object.fromEntries(
      ['OPEN_ETF_AGENT_RUNTIME_STORE', 'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL'].map((name) => [
        name,
        process.env[name]
      ])
    );
    process.env.OPEN_ETF_AGENT_RUNTIME_STORE = 'postgres';
    process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL = testPostgres;
    const hosts = [];
    t.after(async () => {
      for (const host of hosts.reverse()) await host.close();
      for (const [name, value] of Object.entries(old))
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    });
    const env = noGo({ ETF_GUI_DAILY_AUTORUN: '1' });
    const projectDir = await fixture(t);
    const project = await createResearchProject({
      directory: projectDir,
      config: prepareGuiLiveConfig(config, env).config
    });
    await initializeEmptyDaily(projectDir);
    const at = Date.parse('2030-05-12T09:00:00+08:00');
    let now = at - 10 * 60_000;
    const dailyClock = () => now;
    const ledger = await openPostgresDailyWatch(
      projectDir,
      { workspace: project.projectId, connectionString: testPostgres },
      false,
      dailyClock
    );
    t.after(() => ledger.close());
    const version = dailyWatchConfigVersion(await inspectResearchProject({ projectDir }));
    const add = (question, localTime, enabled = true) =>
      ledger.save({ question, localTime, enabled }, undefined, { configVersion: version });
    const labeled = await add('【早报】合成新闻跟踪', '09:00');
    const ordinary = await add('普通合成跟踪', '09:02');
    const paused = await add('【早报】暂停的合成追踪', '09:01', false);
    const bodies = [];
    const options = {
      projectDir,
      expectedExistingProjectId: project.projectId,
      liveConfig: config,
      env,
      dailyClock,
      async fetchImpl(target, init) {
        assert.equal(String(target), OPENAI_RESPONSES_ENDPOINT);
        bodies.push(JSON.parse(init.body));
        return Response.json({
          object: 'response',
          model: OPENAI_RESPONSES_MODEL,
          status: 'completed',
          output: [
            {
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: 'Synthetic native Watch response.' }]
            }
          ]
        });
      }
    };
    let worker = await startLocalScheduledWorker(options);
    hosts.push(worker);
    await worker.sweepDaily();
    assert.equal(bodies.length, 0);
    now = at;
    await worker.sweepDaily();
    assert.equal(bodies.length, 1);
    assert.match(JSON.stringify(bodies[0].input), /Daily Watch Skill: daily-watch-brief/);
    assert.match(JSON.stringify(bodies[0].input), /News window \(Asia\/Shanghai\)/);
    now = at + 2 * 60_000;
    await worker.sweepDaily();
    assert.equal(bodies.length, 2);
    assert.doesNotMatch(JSON.stringify(bodies[1].input), /Daily Watch Skill:|News window/);
    const watches = await ledger.list();
    for (const item of [labeled, ordinary])
      assert.deepEqual(
        watches.find(({ id }) => id === item.id).history.map((r) => r.status),
        ['completed']
      );
    assert.deepEqual(watches.find(({ id }) => id === paused.id).history, []);
    assert.deepEqual(await ledger.pendingEmail(), []);
    await hosts.pop().close();
    worker = await startLocalScheduledWorker(options);
    hosts.push(worker);
    await worker.sweepDaily();
    assert.equal(bodies.length, 2, 'cold restart must not redispatch either occurrence');
  }
);

test('explicit native primary uses just the dedicated OpenAI reference, with no other provider policy', () => {
  const opened = prepareGuiLiveConfig(config, noGo());
  assert.equal(opened.apiKey, key);
  assert.equal(supportsOwnerFreeform(opened.config), true);
  assert.equal(opened.config.openAIResponsesProfile, OWNER_OPENAI_PRIMARY_PROFILE);
  assert.equal(Object.hasOwn(opened, 'openAIKey'), false, 'must not create a secondary route');
  assert.equal(Object.hasOwn(opened.config, 'ownerOpenAIResponses'), false);
  assert.throws(() => prepareGuiLiveConfig({}, noGo()), { code: 'GUI_LIVE_CONFIG_INVALID' });
  assert.throws(() => prepareGuiLiveConfig({ ...config, openAIBackup: {} }, noGo()), {
    code: 'GUI_OWNER_OPENAI_PRIMARY_CONFIG_INVALID'
  });
  assert.throws(
    () => prepareGuiLiveConfig({ ...config, chatFirstHop: 'openai-responses@1' }, noGo()),
    { code: 'GUI_OWNER_OPENAI_PRIMARY_CONFIG_INVALID' }
  );
  assert.throws(() => prepareGuiLiveConfig(config, noGo({ ETF_OPENAI_API_KEY: '' })), {
    code: 'OPENAI_RESPONSES_KEY_MISSING'
  });
  assert.throws(
    () =>
      prepareGuiLiveConfig(
        { ...config, gateway: { ...config.gateway, apiKeyEnv: 'ETF_GUI_PROVIDER_KEY' } },
        noGo()
      ),
    { code: 'PROJECT_OPENAI_RESPONSES_CONFIG' }
  );
  assert.throws(
    () =>
      prepareGuiLiveConfig(
        { ...config, gateway: { ...config.gateway, model: OPENAI_ASTRA_TEXT_MODEL } },
        noGo()
      ),
    { code: 'PROJECT_OPENAI_RESPONSES_CONFIG' }
  );
});

test('a direct owner profile cannot start a public/local/composed GUI or create an unbound Project', async (t) => {
  const projectDir = await fixture(t);
  const project = prepareGuiLiveConfig(config, noGo()).config;
  const expectedExistingProjectId = '00000000-0000-4100-8010-000000000001';
  const opts = { projectDir, liveConfig: config, env: noGo(), expectedExistingProjectId };
  await assert.rejects(
    startLocalGui({ ...opts, processRole: 'web' }),
    /GUI_OWNER_OPENAI_EXISTING_HOST_REQUIRED/
  );
  await assert.rejects(
    createLocalGuiWorkspace({ ...opts, processRole: 'combined' }),
    /GUI_OWNER_OPENAI_EXISTING_HOST_REQUIRED/
  );
  await assert.rejects(
    startLocalScheduledWorker({ ...opts, expectedExistingProjectId: undefined }),
    /GUI_OWNER_OPENAI_EXISTING_HOST_REQUIRED/
  );
  await assert.rejects(createResearchProject({ directory: projectDir, config: project }), {
    code: 'PROJECT_OWNER_OPENAI_POSTGRES_REQUIRED'
  });
  await assert.rejects(stat(projectDir), { code: 'ENOENT' });
});

test('operator preflight refuses a different environment, stale Project hash and unsupported Astra general tools', () => {
  const projectId = '00000000-0000-4100-8010-000000000001',
    hash = '6'.repeat(64);
  const plan = {
    schema: 'owner-openai-route-plan@1',
    environment: 'stage',
    projectId,
    priorConfigSha256: hash,
    gateway: { ...config.gateway, mode: 'live' }
  };
  const binding = {
    schema: 'hosted-owner-existing-binding@1',
    environment: 'stage',
    role: 'web',
    scope: 'owner',
    persistence: 'postgres@1',
    existingProject: true,
    projectId,
    configSha256: hash
  };
  assert.equal(
    inspectOwnerOpenAIPlan(plan, { ...binding, environment: 'production' }).code,
    'BINDING_MISMATCH'
  );
  assert.equal(
    inspectOwnerOpenAIPlan(plan, { ...binding, configSha256: '9'.repeat(64) }).code,
    'BINDING_MISMATCH'
  );
  assert.equal(
    inspectOwnerOpenAIPlan(plan, { ...binding, scope: 'guest' }).code,
    'EXISTING_OWNER_BINDING_REQUIRED'
  );
  assert.equal(
    inspectOwnerOpenAIPlan(
      {
        ...plan,
        gateway: { ...plan.gateway, model: OPENAI_ASTRA_TEXT_MODEL }
      },
      binding
    ).code,
    'ASTRA_GENERAL_TOOLS_NOT_QUALIFIED'
  );
  for (const role of ['web', 'scheduled-worker']) {
    const report = inspectOwnerOpenAIPlan(plan, { ...binding, role });
    assert.equal(report.code, 'PLAN_CONSISTENT_RUNTIME_NOT_CHECKED');
    assert.equal(report.activation, 'not-performed');
    assert.doesNotMatch(JSON.stringify(report), new RegExp(projectId + '|' + hash));
  }
});

test(
  'existing scoped PostgreSQL Owner mount and single Worker use only Responses, with no implicit config change',
  {
    skip: !testPostgres && 'requires isolated test PostgreSQL',
    timeout: 30000
  },
  async (t) => {
    const postgres = new URL(testPostgres);
    assert.ok(['127.0.0.1', '[::1]'].includes(postgres.hostname));
    assert.ok(
      (postgres.pathname === '/owner_route_test' && postgres.username === 'fundlix_fixture') ||
        (/^\/qualification_[a-f0-9]{12}$/.test(postgres.pathname) &&
          postgres.username === 'runtime_' + postgres.pathname.slice('/qualification_'.length)),
      'test requires the isolated local fixture or existing PostgreSQL qualification role'
    );
    const oldEnv = {
      OPEN_ETF_AGENT_RUNTIME_STORE: process.env.OPEN_ETF_AGENT_RUNTIME_STORE,
      OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL
    };
    process.env.OPEN_ETF_AGENT_RUNTIME_STORE = 'postgres';
    process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL = testPostgres;
    const projectDir = await fixture(t);
    const hosts = [];
    t.after(async () => {
      for (const host of hosts.reverse()) await host.close();
      for (const [name, value] of Object.entries(oldEnv))
        if (value !== undefined) process.env[name] = value;
        else delete process.env[name];
    });
    const webConfig = { ...config, connectivity: { web: true } };
    const approved = prepareGuiLiveConfig(webConfig, noGo()).config;
    assert.equal(approved.ownerConnectivity.linkedPdf, undefined);
    assert.equal(approved.ownerConnectivity.evidenceReadOutcomes, undefined);
    const project = await createResearchProject({ directory: projectDir, config: approved });
    await initializeEmptyDaily(projectDir);
    await assert.rejects(
      runDueScheduledTasks({
        projectDir,
        expectedPostgresProjectId: project.projectId,
        resolveControls() {
          assert.fail('the independent Owner profile cannot enter a generic scheduler');
        }
      }),
      { code: 'PROJECT_OWNER_OPENAI_DAILY_WORKER_REQUIRED' }
    );
    const oldProjectDir = join(dirname(projectDir), 'legacy');
    const legacy = await createResearchProject({
      directory: oldProjectDir,
      config: {
        schemaVersion: 'research-project@1',
        capabilities: ['report'],
        gateway: {
          mode: 'live',
          provider: 'opencode-go-owner',
          protocol: 'chat-completions',
          endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
          model: 'legacy-model-fixture',
          apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
        }
      }
    });
    await assert.rejects(
      updateResearchProject({
        projectDir: oldProjectDir,
        config: approved,
        expectedConfigSha256: legacy.configSha256
      }),
      { code: 'PROJECT_OWNER_OPENAI_MIGRATION_REQUIRED' }
    );
    await assert.rejects(stat(join(oldProjectDir, 'config-current.json')), { code: 'ENOENT' });
    const stableBytes = await readFile(join(projectDir, 'project.json'));
    const clock = Date.UTC(new Date().getUTCFullYear() + 1, 1, 4, 1);
    let now = clock - 5 * 60_000;
    t.mock.method(Date, 'now', () => now);
    const calls = [];
    const opts = {
      projectDir,
      expectedExistingProjectId: project.projectId,
      dailyClock: () => now,
      env: noGo({ ETF_GUI_DAILY_AUTORUN: '1' }),
      liveConfig: webConfig,
      async fetchImpl(target, request) {
        assert.equal(String(target), OPENAI_RESPONSES_ENDPOINT);
        assert.equal(request.method, 'POST');
        assert.equal(request.redirect, 'error');
        assert.equal(request.headers.authorization, 'Bearer ' + key);
        const body = JSON.parse(request.body);
        assert.equal(body.model, OPENAI_RESPONSES_MODEL);
        calls.push(body);
        if (
          body.input.some(
            (item) => item.role === 'user' && item.content.includes('Fixture rejected credential')
          )
        )
          return new Response(null, { status: 401 });
        const output =
          calls.length === 1
            ? {
                type: 'function_call',
                status: 'completed',
                call_id: 'call_refuse_local',
                name: 'public_web_read',
                arguments: '{"url":"https://127.0.0.1/synthetic"}'
              }
            : {
                type: 'message',
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: 'Synthetic native Responses answer.' }]
              };
        return Response.json({
          object: 'response',
          model: OPENAI_RESPONSES_MODEL,
          status: 'completed',
          output: [output]
        });
      }
    };
    await assert.rejects(
      createLocalGuiWorkspace({
        ...opts,
        processRole: 'web',
        expectedExistingProjectId: '00000000-0000-4100-8010-000000000001'
      }),
      /GUI_EXISTING_PROJECT_BINDING/
    );
    await assert.rejects(
      createLocalGuiWorkspace({
        ...opts,
        projectDir: oldProjectDir,
        expectedExistingProjectId: legacy.projectId,
        processRole: 'web'
      }),
      /GUI_EXISTING_PROJECT_BINDING/
    );
    assert.equal(await liveCredentialBinding(projectDir, approved), project.configSha256);
    await assert.rejects(
      liveCredentialBinding(projectDir, {
        ...approved,
        gateway: {
          ...approved.gateway,
          provider: 'unrelated'
        }
      }),
      { code: 'PROJECT_LIVE_CREDENTIAL_BINDING_CHANGED' }
    );
    await assert.rejects(
      submitResearchTask({
        projectDir,
        runId: 'missing-authority',
        question: 'Not authorized.',
        sourceManifestSha256: null
      })
    );
    const origin = 'https://owner-openai.example.test';
    const cookie = '__Secure-open-etf-account.session_token=fundlix-fixture-owner';
    const owner = 'fundlix-fixture-owner';
    const launchWeb = async () => {
      const web = await createLocalGuiWorkspace({ ...opts, origin, processRole: 'web' });
      return startAccountSite({
        origin,
        auth: {
          async handler() {
            return Response.json(
              {},
              { headers: { 'set-cookie': cookie + '; Secure; HttpOnly; SameSite=Strict; Path=/' } }
            );
          },
          async getSession(headers) {
            return headers.get('cookie') === cookie ? { user: { id: owner } } : null;
          }
        },
        preparedWorkspaces: new Map([[accountProjectBasename(owner), web]])
      });
    };
    let app = await launchWeb();
    hosts.push(app);
    const send = (path, body, status = 200, authenticated = true) =>
      new Promise((done, reject) => {
        const file = Buffer.isBuffer(body);
        const data = body === undefined ? null : file ? body : Buffer.from(JSON.stringify(body));
        const req = request(
          {
            hostname: '127.0.0.1',
            port: app.port,
            path,
            method: data ? 'POST' : 'GET',
            headers: {
              Host: new URL(origin).host,
              ...(authenticated ? { Cookie: cookie } : {}),
              ...(data
                ? {
                    Origin: origin,
                    'Content-Type': file ? 'application/pdf' : 'application/json',
                    ...(file ? { 'X-PDF-Name': 'original.pdf' } : {}),
                    'Content-Length': data.length
                  }
                : {})
            }
          },
          (res) => {
            const chunks = [];
            res.on('data', (part) => chunks.push(part));
            res.on('end', () => {
              try {
                assert.equal(res.statusCode, status);
                done(JSON.parse(Buffer.concat(chunks).toString()));
              } catch (error) {
                reject(error);
              }
            });
          }
        );
        req.on('error', reject);
        req.end(data ?? undefined);
      });
    await send('/api/workspace', undefined, 401, false);
    await send(
      '/api/auth/sign-in/email',
      { email: 'owner@example.test', password: 'fixture' },
      200,
      false
    );
    const workspace = await send('/api/workspace');
    assert.equal(workspace.liveNotice.connectivity.linkedPdf, true);
    assert.equal(workspace.liveNotice.connectivity.evidenceReadOutcomes, true);
    assert.equal(calls.length, 0, 'workspace capability read must not dispatch a model');
    assert.ok(workspace.capabilities.includes('pdf-attachment'));
    assert.ok(workspace.toolCatalog.tools.some(({ id }) => id === 'pdf-attachment'));
    assert.ok(workspace.toolCatalog.tools.some(({ id }) => id === 'web-read'));
    const path = '/api/conversations/' + (await send('/api/conversations', {}, 201)).id;
    await send(path + '/pdf', await readFile('fixtures/financial-report/orion-fy2024.pdf'), 201);
    assert.equal(calls.length, 0);
    await send(
      path + '/messages',
      { messageId: 'one', question: 'Test the approved tool boundary.' },
      202
    );
    for (let n = 0; n < 150; n++) {
      const { messages } = await send(path);
      if (messages[0] && !messages[0].working && messages[0].status === 'completed') break;
      if (n === 149) assert.fail('synthetic authenticated owner turn did not settle');
      await sleep(25);
    }
    assert.equal(calls.length, 2);
    assert.ok(
      calls[1].input.some(
        (item) => item.type === 'function_call_output' && item.call_id === 'call_refuse_local'
      )
    );
    await send(
      '/api/daily-watch',
      { question: 'Synthetic scheduled owner question.', enabled: true, localTime: '09:00' },
      201
    );
    const worker = await startLocalScheduledWorker(opts);
    hosts.push(worker);
    await assert.rejects(startLocalScheduledWorker(opts));
    assert.equal(calls.length, 2, 'starting Worker before the due time must not send');
    now = clock;
    await worker.sweepDaily();
    for (let n = 0; n < 150; n++) {
      const items = (await send('/api/daily-watch')).items;
      if (items.some((watch) => watch.history.some((run) => run.status === 'completed'))) break;
      if (n === 149) assert.fail('synthetic existing Owner Worker did not settle');
      await sleep(25);
    }
    await worker.sweepDaily();
    assert.equal(calls.length, 3, 'same slot may call exactly once and must not resend');
    const original = await send(path);
    await hosts.pop().close();
    await hosts.pop().close();
    app = await launchWeb();
    hosts.push(app);
    const reopened = await startLocalScheduledWorker(opts);
    hosts.push(reopened);
    const after = await send(path);
    assert.deepEqual(after.messages, original.messages);
    await reopened.sweepDaily();
    assert.equal(
      calls.length,
      3,
      'cold restart must not redispatch an admitted slot or a history read'
    );
    const refusedPath = '/api/conversations/' + (await send('/api/conversations', {}, 201)).id;
    const refusedInput = { messageId: 'refused', question: 'Fixture rejected credential' };
    const refused = await send(refusedPath + '/messages', refusedInput, 202);
    for (let n = 0; n < 150; n++) {
      const { messages } = await send(refusedPath);
      if (messages[0] && !messages[0].working && messages[0].status === 'failed') break;
      if (n === 149) assert.fail('401 fixture did not settle');
      await sleep(25);
    }
    const same = await send(refusedPath + '/messages', refusedInput, 202);
    assert.equal(same.runId, refused.runId);
    assert.equal(
      calls.length,
      4,
      'a rejected OpenAI credential cannot select Go, retry, or create a new Run'
    );
    assert.deepEqual(await readFile(join(projectDir, 'project.json')), stableBytes);
    assert.equal((await inspectResearchProject({ projectDir })).configSha256, project.configSha256);
    assert.doesNotMatch(stableBytes.toString(), new RegExp(key));
    await assert.rejects(
      updateResearchProject({
        projectDir,
        expectedConfigSha256: project.configSha256,
        config: { ...approved, openAIResponsesProfile: 'text-only@1', ownerConnectivity: undefined }
      })
    );
  }
);

test(
  'authenticated native Owner reads one original PDF; private content never joins later web turn',
  {
    skip: !testPostgres && 'requires isolated test PostgreSQL',
    timeout: 60000
  },
  async (t) => {
    const postgres = new URL(testPostgres);
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(postgres.hostname));
    assert.ok(
      (postgres.pathname === '/owner_route_test' && postgres.username === 'fundlix_fixture') ||
        (/^\/qualification_[a-f0-9]{12}$/.test(postgres.pathname) &&
          postgres.username === 'runtime_' + postgres.pathname.slice('/qualification_'.length))
    );
    const oldEnv = {
      OPEN_ETF_AGENT_RUNTIME_STORE: process.env.OPEN_ETF_AGENT_RUNTIME_STORE,
      OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL
    };
    process.env.OPEN_ETF_AGENT_RUNTIME_STORE = 'postgres';
    process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL = testPostgres;
    const projectDir = await fixture(t);
    const hosts = [];
    t.after(async () => {
      for (const host of hosts.reverse()) await host.close();
      for (const [name, value] of Object.entries(oldEnv))
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    });
    const liveConfig = { ...config, connectivity: { web: true } };
    const approved = prepareGuiLiveConfig(liveConfig, noGo()).config;
    const project = await createResearchProject({ directory: projectDir, config: approved });
    await initializeEmptyDaily(projectDir);
    const stableBytes = await readFile(join(projectDir, 'project.json'));
    const calls = [];
    const originalUrl = 'https://native-owner-public.example.com/release';
    const linkedUrl = 'https://native-owner-public.example.com/annual.pdf';
    const publicNetwork = mockWebNetwork(t, {
      passthroughLoopback: true,
      routes: {
        'https://native-owner-public.example.com/robots.txt': {
          body: 'User-agent: *\nAllow: /\n'
        },
        [originalUrl]: {
          body:
            '<html><body><p>Synthetic public release.</p><a href="' +
            linkedUrl +
            '">Public annual PDF</a></body></html>',
          headers: { 'content-type': 'text/html' }
        },
        [linkedUrl]: {
          body: multiPagePdf([[[740, [50, 'Synthetic public linked PDF page one.']]]]),
          headers: { 'content-type': 'application/pdf' }
        }
      }
    });
    const opts = {
      projectDir,
      expectedExistingProjectId: project.projectId,
      env: noGo(),
      liveConfig,
      async fetchImpl(target, request) {
        assert.equal(String(target), OPENAI_RESPONSES_ENDPOINT);
        assert.equal(request.headers.authorization, 'Bearer ' + key);
        const body = JSON.parse(request.body);
        calls.push(body);
        if (body.tools.some((tool) => tool.name === 'read_pdf_page')) {
          assert.ok(
            body.tools.every((tool) =>
              [
                'read_result',
                'read_pdf_page',
                'read_pdf_cell',
                'save_report',
                'select_research_intent',
                'update_research_needs',
                'read_research_skill'
              ].includes(tool.name)
            ),
            'private attachment must not route through external tools'
          );
          const results = body.input.filter((item) => item.type === 'function_call_output');
          let output;
          if (results.length === 0) {
            output = {
              type: 'function_call',
              status: 'completed',
              call_id: 'call_read_pdf',
              name: 'read_pdf_page',
              arguments: JSON.stringify({ page: 1 })
            };
          } else if (results.length === 1) {
            const evidence = JSON.parse(results[0].output).value;
            assert.ok(evidence.text.trim() && evidence.sourceId);
            output = {
              type: 'function_call',
              status: 'completed',
              call_id: 'call_save_pdf',
              name: 'save_report',
              arguments: JSON.stringify({
                text: '# PDF fixture\n\n' + evidence.text.trim() + ' [1]',
                sourceIds: [evidence.sourceId]
              })
            };
          } else {
            output = {
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: 'Synthetic attachment answered.' }]
            };
          }
          return Response.json({
            object: 'response',
            model: OPENAI_RESPONSES_MODEL,
            status: 'completed',
            output: [output]
          });
        }

        assert.ok(
          body.input.some(
            (item) => item.role === 'user' && String(item.content).includes('Ordinary new turn')
          )
        );
        const results = body.input.filter((item) => item.type === 'function_call_output');
        const tool = (callId, name, args) => ({
          type: 'function_call',
          status: 'completed',
          call_id: callId,
          name,
          arguments: JSON.stringify(args)
        });
        let output;
        if (!results.length) {
          assert.ok(body.tools.some(({ name }) => name === 'public_web_read'));
          assert.ok(body.tools.some(({ name }) => name === 'public_web_linked_pdf_page'));
          output = tool('call_public_html', 'public_web_read', { url: originalUrl });
        } else if (results.length === 1) {
          const html = JSON.parse(results[0].output).value;
          assert.equal(html.readOutcome.status, 'verified');
          output = tool('call_public_pdf', 'public_web_linked_pdf_page', {
            linkId: html.pdfLinks.links[0].id,
            page: 1
          });
        } else {
          const html = JSON.parse(results[0].output).value;
          const pdf = JSON.parse(results[1].output).value;
          assert.match(pdf.text, /Synthetic public linked PDF page one/);
          assert.equal(pdf.readOutcome.status, 'verified');
          output = {
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [
              {
                type: 'output_text',
                text:
                  'Synthetic public release. [[WEB:' +
                  html.manifestSha256 +
                  ':1]]\n\n' +
                  'Linked PDF page one. [[PDF:' +
                  pdf.sourceRef +
                  ']]'
              }
            ]
          };
        }
        return Response.json({
          object: 'response',
          model: OPENAI_RESPONSES_MODEL,
          status: 'completed',
          output: [output]
        });
      }
    };
    const origin = 'https://owner-openai.example.test';
    const cookie = '__Secure-open-etf-account.session_token=fundlix-fixture-owner';
    const owner = 'fundlix-fixture-owner';
    const launchWeb = async () => {
      const web = await createLocalGuiWorkspace({ ...opts, origin, processRole: 'web' });
      return startAccountSite({
        origin,
        auth: {
          async handler() {
            return Response.json(
              {},
              { headers: { 'set-cookie': cookie + '; Secure; HttpOnly; SameSite=Strict; Path=/' } }
            );
          },
          async getSession(headers) {
            return headers.get('cookie') === cookie ? { user: { id: owner } } : null;
          }
        },
        preparedWorkspaces: new Map([[accountProjectBasename(owner), web]])
      });
    };
    let app = await launchWeb();
    hosts.push(app);
    const send = (path, body, status = 200, authenticated = true) =>
      new Promise((done, reject) => {
        const file = Buffer.isBuffer(body);
        const data = body === undefined ? null : file ? body : Buffer.from(JSON.stringify(body));
        const req = request(
          {
            hostname: '127.0.0.1',
            port: app.port,
            path,
            method: data ? 'POST' : 'GET',
            headers: {
              Host: new URL(origin).host,
              ...(authenticated ? { Cookie: cookie } : {}),
              ...(data
                ? {
                    Origin: origin,
                    'Content-Type': file ? 'application/pdf' : 'application/json',
                    ...(file ? { 'X-PDF-Name': 'original.pdf' } : {}),
                    'Content-Length': data.length
                  }
                : {})
            }
          },
          (res) => {
            const chunks = [];
            res.on('data', (part) => chunks.push(part));
            res.on('end', () => {
              try {
                assert.equal(res.statusCode, status);
                done(JSON.parse(Buffer.concat(chunks).toString()));
              } catch (error) {
                reject(error);
              }
            });
          }
        );
        req.on('error', reject);
        req.end(data ?? undefined);
      });

    await send('/api/workspace', undefined, 401, false);
    const workspace = await send('/api/workspace');
    assert.ok(workspace.capabilities.includes('pdf-attachment'));
    assert.ok(workspace.toolCatalog.tools.some(({ id }) => id === 'pdf-attachment'));
    assert.ok(workspace.toolCatalog.tools.some(({ id }) => id === 'linked-pdf'));
    const path = '/api/conversations/' + (await send('/api/conversations', {}, 201)).id;
    const bytes = await readFile('fixtures/financial-report/orion-fy2024.pdf');
    await send(path + '/pdf', bytes, 401, false);
    await send(path + '/pdf', Buffer.from('invalid PDF'), 422);
    const attachment = await send(path + '/pdf', bytes, 201);
    assert.match(attachment.id, /^[a-f0-9]{64}$/);
    assert.ok(attachment.pages > 0);
    // CLI/task callers cannot reinterpret ordinary or composed source manifests
    // as authorized native Owner attachments.
    const text = await importProjectSources({ projectDir, files: ['src/gui/etf-fees.md'] });
    const mixed = await composeProjectLocalSources({
      projectDir,
      textSha256: text.manifestSha256,
      pdfSha256: attachment.id
    });
    for (const source of [text, mixed])
      await assert.rejects(
        submitResearchTask({
          projectDir,
          runId: 'reject-' + source.manifestSha256.slice(0, 12),
          question: 'Unapproved attached text',
          sourceManifestSha256: source.manifestSha256,
          authorization: { providerApproved: true, dataApproved: true, costApproved: true }
        }),
        { code: 'PROJECT_OWNER_OPENAI_ATTACHMENT_UNSUPPORTED' }
      );

    const explicitTask = {
      projectDir,
      question: 'Local PDF only',
      sourceManifestSha256: attachment.id,
      authorization: { providerApproved: true, dataApproved: true, costApproved: true }
    };
    await assert.rejects(
      submitResearchTask({
        ...explicitTask,
        runId: 'reject-no-cost',
        authorization: { ...explicitTask.authorization, costApproved: false }
      }),
      { code: 'PROJECT_LIVE_APPROVAL_REQUIRED' }
    );
    await assert.rejects(
      submitResearchTask({
        ...explicitTask,
        runId: 'reject-other-project',
        expectedPostgresProjectId: '00000000-0000-4100-8010-000000000001'
      }),
      { code: 'PROJECT_POSTGRES_BINDING_MISMATCH' }
    );
    await assert.rejects(
      submitResearchTask({
        ...explicitTask,
        runId: 'reject-report-delivery',
        reportDelivery: 'artifact-required@1'
      }),
      { code: 'PROJECT_OWNER_OPENAI_ATTACHMENT_UNSUPPORTED' }
    );
    assert.equal(calls.length, 0);
    const other = '/api/conversations/' + (await send('/api/conversations', {}, 201)).id;
    const pdfInput = {
      messageId: 'private-pdf',
      question: 'What does the sample PDF say?',
      attachmentId: attachment.id,
      researchDepth: 'standard',
      skillId: 'auto'
    };
    await send(other + '/messages', pdfInput, 400);
    assert.equal(calls.length, 0, 'foreign conversation cannot acquire PDF');
    await send(path + '/messages', pdfInput, 202);
    let completedPdf;
    for (let n = 0; n < 150; n++) {
      const { messages } = await send(path);
      const m = messages.find(({ id }) => id === pdfInput.messageId);
      if (m && !m.working && ['completed', 'failed'].includes(m.status)) {
        completedPdf = m;
        break;
      }
      await sleep(25);
    }
    assert.equal(
      completedPdf?.status,
      'completed',
      JSON.stringify({
        last: (await send(path)).messages.find(({ id }) => id === pdfInput.messageId)?.code,
        calls: calls.length
      })
    );
    assert.deepEqual(completedPdf.attachment, attachment);
    assert.equal(completedPdf.output.sources.length, 1);
    assert.equal(completedPdf.output.sources[0].pdfPage, 1);
    assert.ok(completedPdf.output.report.text.includes(completedPdf.output.sources[0].text.trim()));
    assert.equal(calls.length, 3);
    await send(path + '/messages', pdfInput, 202);
    assert.equal(calls.length, 3, 'accepted PDF replay must not dispatch');
    await send(path + '/messages', { messageId: 'after-pdf', question: 'Ordinary new turn' }, 202);
    for (let n = 0; n < 250; n++) {
      const { messages } = await send(path);
      const m = messages.find(({ id }) => id === 'after-pdf');
      if (m && !m.working && m.status === 'completed') break;
      if (n === 249 || m?.status === 'failed')
        assert.fail('ordinary turn after attachment did not settle');
      await sleep(25);
    }
    const wire = JSON.stringify(calls.slice(3));
    assert.ok(calls[3].tools.some(({ name }) => name === 'public_web_read'));
    assert.ok(calls[3].tools.some(({ name }) => name === 'public_web_linked_pdf_page'));
    const { messages: ordinaryMessages } = await send(path);
    const ordinary = ordinaryMessages.find(({ id }) => id === 'after-pdf');
    const { definition } = await (
      await import('../src/research-project/project.mts')
    ).inspectResearchTask({ projectDir, runId: ordinary.runId });
    const { ORIGINAL_READ_OUTCOME } = await import('../src/web/original-read-outcome.mts');
    assert.equal(definition.ownerEvidenceReadRevision, ORIGINAL_READ_OUTCOME);
    assert.equal(definition.config.ownerConnectivity.linkedPdf, undefined);
    assert.equal(definition.config.ownerConnectivity.evidenceReadOutcomes, undefined);
    assert.ok(!wire.includes(completedPdf.output.sources[0].text.trim()));
    assert.ok(!wire.includes(pdfInput.question));
    assert.equal(calls.length, 6);
    assert.deepEqual(
      publicNetwork.calls.map((row) => row.url),
      [
        'https://native-owner-public.example.com/robots.txt',
        originalUrl,
        'https://native-owner-public.example.com/robots.txt',
        linkedUrl
      ]
    );

    const beforeRead = publicNetwork.calls.length;
    const sources = await send(path + '/messages/after-pdf/sources');
    assert.ok(
      sources.readSources.some(
        (row) =>
          row.kind === 'web-pdf-original-page' &&
          row.url === linkedUrl &&
          row.cited === true &&
          row.readOutcome.status === 'verified'
      )
    );
    assert.equal(publicNetwork.calls.length, beforeRead, 'cold evidence reads never fetch again');
    assert.deepEqual(await readFile(join(projectDir, 'project.json')), stableBytes);
  }
);
