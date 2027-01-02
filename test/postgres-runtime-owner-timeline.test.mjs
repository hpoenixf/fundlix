import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { withPostgresRuntimeScope } from '../src/postgres/async-transaction.mts';
import { createHash } from 'node:crypto';
import { openNativePostgresSession } from '../src/session/owner.mts';
import { inspectResearchRecovery } from '../src/research-project/recovery.mts';
import { accountProjectBasename, startAccountSite } from '../src/account/site.mts';
import {
  createConversation,
  submitConversationMessage,
  workConversationMessage
} from '../src/conversation/service.mts';
import { createLocalGuiWorkspace, startLocalGui } from '../src/gui-host/server.mts';
import {
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../src/providers/chat.mts';
import { inspectResearchProject, inspectResearchTask } from '../src/research-project/project.mts';
import { OPENAI_RESPONSES_MODEL } from '../src/providers/openai-responses.mts';
import {
  enactDeferredRetirement,
  inDeferredRetirementFixture,
  retireResponsesRoute
} from './helpers/retired-responses-route.mjs';
import { importProjectSources } from '../src/research-project/sources.mts';

const postgres = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const playwright = process.env.GUI_PDF_PLAYWRIGHT;
const origin = 'https://owner-timeline.example.test';
const timelinePath = '/api/owner-timeline';
const scopeHeader = 'x-owner-timeline-workspace';
const cookie = (subject) => '__Secure-open-etf-account.session_token=' + subject;
const subjects = ['fixture-owner-a', 'fixture-owner-b'];
const approval = { providerApproved: true, dataApproved: true, costApproved: true };

function http(app, path, { subject, method = 'GET', body, headers = {} } = {}) {
  const bytes = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  return new Promise((accept, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port: app.port,
        path,
        method,
        headers: {
          Host: new URL(origin).host,
          ...(subject ? { Cookie: cookie(subject) } : {}),
          ...(['POST', 'PATCH', 'DELETE'].includes(method) ? { Origin: origin } : {}),
          ...(bytes ? { 'Content-Type': 'application/json', 'Content-Length': bytes.length } : {}),
          ...headers
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (part) => chunks.push(part));
        res.on('error', reject);
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          const body =
            raw.length && res.headers['content-type']?.startsWith('application/json')
              ? JSON.parse(raw.toString('utf8'))
              : null;
          accept({ status: res.statusCode, headers: res.headers, body, raw });
        });
      }
    );
    req.setTimeout(5000, () => req.destroy(new Error('synthetic HTTP fixture timed out')));
    req.on('error', (error) => {
      if (error.code !== 'ECONNREFUSED') return reject(error);
      const labelled = new Error('account HTTP fixture refused the connection', { cause: error });
      labelled.code = 'FIXTURE_ACCOUNT_HTTP_ECONNREFUSED';
      reject(labelled);
    });
    req.end(bytes);
  });
}

async function requireRestrictedFixture() {
  const url = new URL(postgres);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
  const client = new pg.Client({ connectionString: postgres, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    const { rows } = await client.query(`
      SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
        OR has_database_privilege(current_user,current_database(),'CREATE') AS privileged
      FROM pg_roles WHERE rolname=current_user`);
    assert.equal(rows[0].privileged, false);
  } finally {
    await client.end();
  }
}

function options(projectDir, model = 1) {
  return {
    projectDir,
    processRole: 'web',
    origin,
    env: { ETF_GUI_PROVIDER_KEY: 'synthetic-placeholder' },
    liveConfig: {
      gateway: {
        provider: OPENCODE_GO_OWNER_PROVIDER,
        endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
        model: 'fixture-timeline',
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      },
      limits: { model }
    }
  };
}

const scheduleQuestion = '最近 12 小时发生的跟美股有关的消息，重点看纳斯达克';
const schedulePrompts = new Map([
  [
    '创建定时任务，每天早上 九点告诉我' + scheduleQuestion,
    { kind: 'daily', question: scheduleQuestion, localTime: '09:00' }
  ],
  [
    '请从明天起，把纳斯达克的前十二小时要闻放到上午九点的每日追踪',
    { kind: 'daily', question: '纳斯达克前十二小时要闻', localTime: '09:00' }
  ],
  ['每日醒来后关注纳斯达克', { kind: 'clarification', missing: 'time' }],
  ['每个工作日上午九点汇总纳斯达克', { kind: 'clarification', missing: 'unsupported-timing' }],
  [
    '每天上午九点给我合成编译失败提示',
    { kind: 'daily', question: '合成编译失败提示', localTime: '09:00' }
  ],
  [
    '每天美东时间上午九点关注纳斯达克',
    { kind: 'daily', question: scheduleQuestion, localTime: '09:00', timeZone: 'America/New_York' }
  ]
]);

// Native Account and original Responses wire, with only the model action
// stubbed. No model service or email is contacted.
async function scheduleFixtureConfig(projectDir, maxModels, checkDispatch, manualGate) {
  const { accountRequestSession } = await import('../src/account/site.mts');
  const { OPENAI_RESPONSES_ENDPOINT, OPENAI_RESPONSES_MODEL, OWNER_OPENAI_PRIMARY_PROFILE } =
    await import('../src/providers/openai-responses.mts');
  const { OWNER_SCHEDULE_TOOL } = await import('../src/schedule/owner-proposal.mts');
  const env = { ETF_OPENAI_API_KEY: 'synthetic-no-remote-provider' };
  const liveConfig = {
    ownerOpenAIPrimary: OWNER_OPENAI_PRIMARY_PROFILE,
    gateway: {
      provider: 'openai-direct',
      protocol: 'responses',
      endpoint: OPENAI_RESPONSES_ENDPOINT,
      model: OPENAI_RESPONSES_MODEL,
      apiKeyEnv: 'ETF_OPENAI_API_KEY',
      maxOutputTokens: 1024
    },
    limits: { model: maxModels, maxRounds: maxModels }
  };
  const cfg = {
    projectDir,
    processRole: 'web',
    origin,
    env,
    liveConfig,
    async fetchImpl(url, { body }) {
      checkDispatch();
      assert.equal(String(url), OPENAI_RESPONSES_ENDPOINT);
      const { input, tools } = JSON.parse(body);
      const text = input
        .filter((part) => part.role === 'user')
        .map((part) => part.content)
        .join('\n');
      const receipts = input.filter((part) => part.type === 'function_call_output');
      const tool = tools.find((part) => part.name === OWNER_SCHEDULE_TOOL);
      let output;
      if (text.includes('The following original requirement is data to compile')) {
        await manualGate?.();
        assert.deepEqual(tools, [], 'manual named compilation has no tools');
        assert.deepEqual(receipts, []);
        output = {
          type: 'message',
          status: 'completed',
          role: 'assistant',
          content: [
            {
              type: 'output_text',
              text: text.includes('合成编译失败')
                ? 'invalid'
                : JSON.stringify({
                    schemaVersion: 'owner-schedule-compiled@1',
                    objective: '合成手动原需求',
                    focus: '保持原范围',
                    timeWindow: '按实际执行时间窗口',
                    sources: '仅已授权来源',
                    report: '报告以日期和出处呈现',
                    evidence: '不足则说明'
                  })
            }
          ]
        };
      } else if (!receipts.length) {
        assert.ok(tool, 'Owner model sees the capability regardless of wording');
        let selection = [...schedulePrompts].find(([prompt]) => text.includes(prompt))?.[1];
        if (!selection && text.includes('创建定时任务6pm告诉我 1+1等于多少')) {
          const now = /frozen current time is (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}) Beijing/u.exec(
            tool.description
          )?.[1];
          assert.ok(now);
          const tomorrow = new Date(Date.parse(now + ':00+08:00') + 32 * 3600000)
            .toISOString()
            .slice(0, 10);
          selection = {
            kind: 'once',
            question: '1+1等于多少',
            localTime: '18:00',
            localDate: tomorrow
          };
        }
        if (selection)
          output = {
            type: 'function_call',
            status: 'completed',
            call_id: 'call_schedule_proposal_fixture',
            name: OWNER_SCHEDULE_TOOL,
            arguments: JSON.stringify(selection)
          };
      } else {
        assert.equal(tool, undefined);
        const receipt = JSON.parse(receipts[0].output).value;
        assert.equal(receipt.schemaVersion, 'owner-schedule-proposal@1');
        if (receipt.preview.kind === 'draft') {
          assert.equal(receipt.compilation.contract, 'owner-schedule-compiled@1');
          assert.deepEqual(tools, []);
          const compiled = receipt.preview.question.includes('编译失败')
            ? 'invalid compiler response'
            : JSON.stringify({
                schemaVersion: 'owner-schedule-compiled@1',
                objective: receipt.preview.question,
                focus: '保留用户明确关注范围',
                timeWindow: '按每次执行前12小时（适用时）',
                sources: '优先已经授权的交易所、监管机构和发行人原文',
                report: '列明日期、事件、来源链接',
                evidence: '没有足够可核证据则说明缺口'
              });
          output = {
            type: 'message',
            status: 'completed',
            role: 'assistant',
            content: [{ type: 'output_text', text: compiled }]
          };
        }
      }
      output ??= {
        type: 'message',
        status: 'completed',
        role: 'assistant',
        content: [{ type: 'output_text', text: '合成答复，是否保存以任务账本为准。' }]
      };
      return Response.json({
        object: 'response',
        model: OPENAI_RESPONSES_MODEL,
        status: 'completed',
        usage: { input_tokens: 20, output_tokens: 12, total_tokens: 32 },
        output: [output]
      });
    }
  };
  const { prepareGuiLiveConfig } = await import('../src/gui-host/live-config.mts');
  const { createResearchProject } = await import('../src/research-project/project.mts');
  const { initializeEmptyDaily } = await import('../src/gui-host/migrate-daily.mts');
  const { projectId } = await createResearchProject({
    directory: projectDir,
    config: prepareGuiLiveConfig(liveConfig, env).config
  });
  await initializeEmptyDaily(projectDir);
  return { cfg, projectId, session: accountRequestSession };
}

async function fixture(
  t,
  maxModels = 1,
  observe = undefined,
  nativeSchedule = false,
  manualGate = undefined
) {
  await requireRestrictedFixture();
  const names = ['OPEN_ETF_AGENT_RUNTIME_STORE', 'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL'];
  const env = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  process.env[names[0]] = 'postgres';
  process.env[names[1]] = postgres;
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/owner-timeline-'));
  let app,
    wire = 0,
    booted = false;
  const mounts = [];
  const bindings = new Map();
  t.after(async () => {
    try {
      await app?.close();
      for (const mount of mounts) await mount.close();
    } finally {
      for (const name of names) {
        if (env[name] === undefined) delete process.env[name];
        else process.env[name] = env[name];
      }
      await rm(root, { recursive: true, force: true });
    }
  });
  const preparedWorkspaces = new Map();
  for (const subject of subjects) {
    const slug = accountProjectBasename(subject);
    const projectDir = join(root, slug);
    const cfg = {
      ...options(projectDir, maxModels),
      async fetchImpl(url, { body }) {
        assert.equal(String(url), OPENCODE_GO_CURRENT_ENDPOINT);
        assert.ok(booted, 'no provider calls on mount or timeline read');
        wire++;
        const messages = JSON.parse(body).messages;
        observe?.(messages);
        if (
          messages.some(
            (m) => typeof m.content === 'string' && m.content.includes('Failure fixture')
          )
        )
          return Response.json(
            { error: { message: 'Synthetic transport rejection' } },
            { status: 400 }
          );
        const mentions = (text) =>
          messages.some((m) => typeof m.content === 'string' && m.content.includes(text));
        const answer = mentions('inventory-802')
          ? 'Warehouse count: 502 cartons.'
          : mentions('portfolio-401')
            ? 'Set aside 12000 for scheduled costs.'
            : mentions('Browser original fixture')
              ? 'Canonical **answer** for the browser fixture.'
              : mentions('Sibling browser fixture.')
                ? 'Sibling canonical answer.'
                : 'Original answer fixture.';
        return Response.json({
          usage: { prompt_tokens: 17, completion_tokens: 8, total_tokens: 25 },
          choices: [
            {
              message: { role: 'assistant', content: answer },
              finish_reason: 'stop'
            }
          ]
        });
      }
    };
    let mounted;
    if (nativeSchedule) {
      const native = await scheduleFixtureConfig(
        projectDir,
        maxModels,
        () => {
          assert.ok(booted, 'no provider calls on mount or timeline read');
          wire++;
        },
        manualGate
      );
      mounted = await createLocalGuiWorkspace({
        ...native.cfg,
        expectedExistingProjectId: native.projectId,
        accountOwnerSession: (req) => native.session(req, subject)
      });
    } else {
      const bootstrap = await createLocalGuiWorkspace(cfg);
      await bootstrap.close();
      const { projectId } = await inspectResearchProject({ projectDir });
      mounted = await createLocalGuiWorkspace({ ...cfg, expectedExistingProjectId: projectId });
    }
    bindings.set(subject, projectDir);
    preparedWorkspaces.set(slug, mounted);
    mounts.push(mounted);
  }
  const activeSessions = new Set(subjects);
  app = await startAccountSite({
    origin,
    preparedWorkspaces,
    auth: {
      async handler() {
        assert.fail('timeline does not send sign-in or change a session');
      },
      async getSession(headers) {
        const owner = subjects.find(
          (id) => activeSessions.has(id) && headers.get('cookie') === cookie(id)
        );
        return owner ? { user: { id: owner } } : null;
      }
    }
  });
  return {
    root,
    revokeFixtureSession: (subject) => activeSessions.delete(subject),
    projectDir: (subject) => bindings.get(subject),
    read: (path, subject = subjects[0]) => http(app, path, { subject }),
    request: (path, options) => http(app, path, options),
    allowFixtureModel: () => {
      booted = true;
    },
    disableModel: () => {
      booted = false;
    },
    modelCalls: () => wire
  };
}
const messagePath = (projectDir, conversationId, messageId) =>
  join(projectDir, 'conversations', conversationId, 'messages', messageId + '.json');
async function submit(projectDir, conversationId, messageId, text, extra = {}) {
  return submitConversationMessage({
    projectDir,
    conversationId,
    messageId,
    text,
    sourceManifestSha256: null,
    authorization: approval,
    ...extra
  });
}

const retiredOwnerAnswerTest =
  'native Owner historical Responses answer remains readable only by its current authorized account';
test(
  retiredOwnerAnswerTest,
  { skip: !postgres && 'requires disposable PostgreSQL', timeout: 75000 },
  async (t) => {
    if (!inDeferredRetirementFixture()) {
      // Isolate the existing policy fixture. No mutation of provider code, real
      // identity, production credentials, or another test's module cache.
      const env = Object.fromEntries(
        ['PATH', 'HOME', 'TMPDIR', 'LANG', 'OPEN_ETF_TEST_POSTGRES_URL']
          .map((name) => [name, process.env[name]])
          .filter(([, value]) => value !== undefined)
      );
      let stdout;
      try {
        ({ stdout } = await promisify(execFile)(
          process.execPath,
          [
            '--import',
            retireResponsesRoute(OPENAI_RESPONSES_MODEL, { deferred: true }),
            '--test',
            '--test-reporter=tap',
            '--test-name-pattern=^' + retiredOwnerAnswerTest + '$',
            fileURLToPath(import.meta.url)
          ],
          { env, timeout: 65000 }
        ));
      } catch (error) {
        const phases = Array.from(
          String(error.stdout ?? '').matchAll(
            /^# retired_owner_answer_phase (mounted|published|retired|same-bytes|foreign-denied|revoked-denied)$/gm
          )
        );
        assert.fail(
          'isolated retired Owner fixture failed at ' + (phases.at(-1)?.[1] ?? 'startup')
        );
      }
      assert.ok(
        /^# tests 1$/m.test(stdout) &&
          /^# pass 1$/m.test(stdout) &&
          /^# fail 0$/m.test(stdout) &&
          /^# skipped 0$/m.test(stdout) &&
          /^# retired_owner_answer_phase revoked-denied$/m.test(stdout),
        'expected one fully qualified isolated retired Owner assertion'
      );
      return;
    }

    const f = await fixture(t, 2, undefined, true);
    t.diagnostic('retired_owner_answer_phase mounted');
    const [owner, sibling] = subjects;
    const projectDir = f.projectDir(owner);
    assert.equal(
      (await inspectResearchProject({ projectDir })).config.gateway.model,
      OPENAI_RESPONSES_MODEL
    );
    f.allowFixtureModel();
    const created = await f.request('/api/conversations', {
      subject: owner,
      method: 'POST',
      body: {}
    });
    assert.equal(created.status, 201);
    const path = '/api/conversations/' + created.body.id;
    const messageId = 'retired-owner-answer';
    const admitted = await f.request(path + '/messages', {
      subject: owner,
      method: 'POST',
      body: { messageId, question: 'Explain a fictional non-scheduled observation.' }
    });
    assert.equal(admitted.status, 202);
    let finished;
    for (let i = 0; i < 100; i++) {
      const detail = await f.read(path, owner);
      const row = detail.body?.messages?.find((item) => item.id === messageId);
      if (row && !row.working && ['completed', 'failed'].includes(row.status)) {
        finished = row;
        break;
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(finished?.status, 'completed');
    const bodyPath = path + '/messages/' + messageId + '/body';
    const original = await f.read(bodyPath, owner);
    assert.equal(original.status, 200);
    assert.equal(original.body.body.text, '合成答复，是否保存以任务账本为准。');
    assert.equal(f.modelCalls(), 1);
    t.diagnostic('retired_owner_answer_phase published');
    f.disableModel();

    // Retire this previously admitted route within the isolated test process.
    // This is an already mounted workspace, not a route migration or restart.
    enactDeferredRetirement();
    await assert.rejects(inspectResearchProject({ projectDir }), {
      code: 'PROJECT_OPENAI_RESPONSES_CONFIG'
    });
    t.diagnostic('retired_owner_answer_phase retired');
    const historical = await f.read(bodyPath, owner);
    assert.equal(historical.status, 200);
    assert.deepEqual(historical.raw, original.raw);
    t.diagnostic('retired_owner_answer_phase same-bytes');
    const other = await f.read(bodyPath, sibling);
    assert.equal(other.status, 404);
    assert.notDeepEqual(other.raw, original.raw);
    t.diagnostic('retired_owner_answer_phase foreign-denied');
    assert.ok(f.revokeFixtureSession(owner));
    const revoked = await f.read(bodyPath, owner);
    assert.equal(revoked.status, 401);
    assert.notDeepEqual(revoked.raw, original.raw);
    assert.equal((await f.request(bodyPath, {})).status, 401);
    assert.equal(f.modelCalls(), 1, 'historical read and revocation must not call the model');
    t.diagnostic('retired_owner_answer_phase revoked-denied');
  }
);

test(
  'owner timeline preserves tied pairs, original status and routes across pages without dispatch',
  {
    skip: !postgres && 'requires disposable PostgreSQL',
    timeout: 75_000
  },
  async (t) => {
    const f = await fixture(t),
      [a, b] = subjects,
      projectDir = f.projectDir(a);
    const one = 'conversation-a',
      two = 'conversation-z',
      id = 'same-message';
    for (const conversationId of [one, two, 'attached-input'])
      await createConversation({ projectDir, conversationId });
    await createConversation({ projectDir: f.projectDir(b), conversationId: one });

    f.allowFixtureModel();
    async function sendAndSettle(conversationId, question, status) {
      const route = '/api/conversations/' + conversationId;
      const response = await f.request(route + '/messages', {
        subject: a,
        method: 'POST',
        body: { question, messageId: id }
      });
      assert.equal(response.status, 202, JSON.stringify(response.body));
      for (let attempt = 0; attempt < 160; attempt++) {
        const detail = await f.read(route + '?turns=50&through=' + id);
        assert.equal(detail.status, 200, JSON.stringify(detail.body));
        const row = detail.body.messages.find((m) => m.id === id);
        if (row?.status === status && row.working === false) return row;
        await new Promise((next) => setTimeout(next, 25));
      }
      assert.fail('synthetic original did not settle');
    }
    const completed = await sendAndSettle(one, '比较两种虚构方案 🧪', 'completed');
    const failed = await sendAndSettle(two, 'Failure fixture', 'failed');
    f.disableModel();
    assert.equal(f.modelCalls(), 2);
    const utc = new Date('2026-02-04T08:00:00.000Z');
    await Promise.all([
      utimes(messagePath(projectDir, one, id), utc, utc),
      utimes(messagePath(projectDir, two, id), utc, utc)
    ]);
    const old = await submit(projectDir, one, 'older', 'An older, independent turn.');
    const older = new Date('2026-02-03T08:00:00.000Z');
    await utimes(messagePath(projectDir, one, 'older'), older, older);
    const sibling = await submit(f.projectDir(b), one, id, 'Sibling owner fixture.');
    await utimes(messagePath(f.projectDir(b), one, id), utc, utc);

    const material = join(projectDir, 'fixture.md');
    await writeFile(material, 'Synthetic file evidence.');
    const manifest = await importProjectSources({ projectDir, files: [material] });
    await submit(projectDir, 'attached-input', 'attachment', 'Attached content must not appear.', {
      sourceManifestSha256: manifest.manifestSha256
    });
    const date = '2026-02-04',
      watchId = 'w' + '1'.repeat(24);
    const daily = 'daily-' + watchId + '-2026';
    await createConversation({ projectDir, conversationId: daily });
    await submit(projectDir, daily, 'day-' + date, 'Scheduled input must not appear.', {
      dailyResearch: { date, watchId, revision: 1, baseline: null }
    });

    // The synthetic test changed immutable intent mtimes after original detail
    // reads. Notify the same directory stamp a real immutable write changes.
    for (const conversationId of [one, two]) {
      const messages = join(projectDir, 'conversations', conversationId, 'messages');
      await utimes(messages, new Date(), new Date());
    }

    const step = (cursor) =>
      f.read(timelinePath + '?limit=1' + (cursor ? '&cursor=' + cursor : ''));
    const first = await step();
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(first.body.items, [
      {
        conversationId: two,
        messageId: id,
        submittedAt: utc.toISOString(),
        question: 'Failure fixture',
        status: 'failed',
        working: false,
        detailHref: '/api/conversations/' + two + '?turns=50&through=' + id,
        answerHref: '/api/conversations/' + two + '/messages/' + id + '/body'
      }
    ]);
    assert.ok(first.body.nextCursor);
    const latest = await submit(projectDir, two, 'newer', 'Inserted after the first page.');
    const second = await step(first.body.nextCursor);
    assert.equal(second.status, 200, JSON.stringify(second.body));
    const [turn] = second.body.items;
    assert.deepEqual(
      [turn.conversationId, turn.messageId, turn.question, turn.status],
      [one, id, '比较两种虚构方案 🧪', 'completed']
    );
    const originalDetail = await f.read(turn.detailHref);
    assert.equal(originalDetail.status, 200, JSON.stringify(originalDetail.body));
    assert.equal(originalDetail.body.messages.at(-1).runId, completed.runId);
    const originalAnswer = await f.read(turn.answerHref);
    assert.equal(originalAnswer.status, 200, JSON.stringify(originalAnswer.body));
    assert.equal(originalAnswer.body.body.text, 'Original answer fixture.');
    const originalFailed = await f.read(first.body.items[0].detailHref);
    assert.equal(originalFailed.status, 200, JSON.stringify(originalFailed.body));
    assert.equal(originalFailed.body.messages.at(-1).runId, failed.runId);
    const third = await step(second.body.nextCursor);
    assert.equal(third.status, 200);
    assert.deepEqual(
      third.body.items.map((m) => [m.conversationId, m.messageId, m.status]),
      [[one, 'older', 'active']]
    );
    assert.equal(third.body.nextCursor, null);
    assert.equal((await step()).body.items[0].messageId, 'newer');

    const ownPage = await f.read(timelinePath + '?limit=50');
    assert.deepEqual(
      ownPage.body.items.map((m) => m.messageId),
      ['newer', id, id, 'older']
    );
    assert.doesNotMatch(
      JSON.stringify(ownPage.body),
      /Attached content|Scheduled input|Original answer fixture|Sibling owner fixture|sourceManifest|previousReport|privateStore/
    );
    const siblingPage = await f.read(timelinePath, b);
    assert.deepEqual(
      siblingPage.body.items.map((m) => m.question),
      ['Sibling owner fixture.']
    );
    for (const [runId, expect] of [
      [completed.runId, 'completed'],
      [failed.runId, 'failed'],
      [old.runId, 'active'],
      [latest.runId, 'active']
    ])
      assert.equal((await inspectResearchTask({ projectDir, runId })).run.status, expect);
    assert.equal(
      (await inspectResearchTask({ projectDir: f.projectDir(b), runId: sibling.runId })).run.status,
      'active'
    );
    assert.equal(f.modelCalls(), 2);
  }
);

test(
  'owner timeline refuses unavailable storage, malformed/foreign cursors, unauthorized origins and writes',
  {
    skip: !postgres && 'requires disposable PostgreSQL',
    timeout: 75_000
  },
  async (t) => {
    const f = await fixture(t),
      [a, b] = subjects,
      projectDir = f.projectDir(a);
    const guest = await f.request(timelinePath, { subject: 'unbound-visitor' });
    assert.equal(guest.status, 401);
    const forged = await f.request(timelinePath, { headers: { 'X-Owner': a } });
    assert.equal(forged.status, 401);
    for (const path of ['/timeline', '/owner-timeline.css', '/owner-timeline.mjs']) {
      assert.equal((await f.request(path)).status, 401);
      assert.equal((await f.read(path, a)).status, 200);
    }
    const workspace = await f.read('/api/workspace', a);
    assert.ok(workspace.body.capabilities.includes('owner-timeline'));
    const loopback = await startLocalGui({
      ...options(join(f.root, 'loopback')),
      origin: undefined
    });
    t.after(() => loopback.close());
    assert.equal((await fetch(loopback.origin + timelinePath)).status, 404);

    const empty = await f.read(timelinePath);
    assert.deepEqual(empty.body, { items: [], nextCursor: null });
    assert.equal(empty.status, 200);
    assert.equal(empty.headers['cache-control'], 'private, no-store');
    assert.equal(empty.headers.vary, 'Cookie, X-Owner-Timeline-Workspace');
    const aScope = empty.headers[scopeHeader];
    const bScope = (await f.read(timelinePath, b)).headers[scopeHeader];
    assert.match(aScope, /^[a-f0-9]{64}$/);
    assert.match(bScope, /^[a-f0-9]{64}$/);
    assert.notEqual(aScope, bScope);
    const conversationId = 'ordinal-fixture';
    await createConversation({ projectDir, conversationId });
    await submit(projectDir, conversationId, 'one', 'First plain input.');
    await submit(projectDir, conversationId, 'two', 'Second plain input.');
    const before = await readFile(messagePath(projectDir, conversationId, 'two'));
    const { body } = await f.read(timelinePath + '?limit=1');
    assert.ok(body.nextCursor);
    assert.equal((await f.read(timelinePath + '?cursor=' + body.nextCursor, b)).status, 404);
    const bound = await f.request(timelinePath + '?cursor=' + body.nextCursor, {
      subject: a,
      headers: { [scopeHeader]: aScope }
    });
    assert.equal(bound.status, 200);
    assert.equal(bound.headers[scopeHeader], aScope);
    const malformed = await f.read(timelinePath + '?cursor=' + body.nextCursor + '?invalid');
    assert.deepEqual(
      [malformed.status, malformed.body.error],
      [400, 'OWNER_TIMELINE_CURSOR_INVALID']
    );
    const badQuery = await f.read(timelinePath + '?workspace=foreign');
    assert.deepEqual([badQuery.status, badQuery.body.error], [400, 'OWNER_TIMELINE_QUERY_INVALID']);
    for (const suffix of ['?limit=51', '?limit=01', '?limit=1&limit=2', '?cursor=']) {
      const bad = await f.read(timelinePath + suffix);
      assert.equal(bad.status, 400);
    }
    assert.equal(
      (await f.request(timelinePath, { subject: a, method: 'POST', body: {} })).status,
      405
    );
    const sameOrigin = await f.request(timelinePath, {
      subject: a,
      headers: { Origin: 'https://elsewhere.example.test' }
    });
    assert.equal(sameOrigin.status, 403);
    const databaseEnv = 'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL';
    const unknownDatabase = new URL(postgres);
    unknownDatabase.pathname = '/missing_owner_timeline_fixture';
    process.env[databaseEnv] = unknownDatabase.toString();
    try {
      const unavailable = await f.read(timelinePath);
      assert.deepEqual(
        [unavailable.status, unavailable.body],
        [503, { error: 'OWNER_TIMELINE_UNAVAILABLE' }]
      );
      // A stale view must be blocked by the server-resolved new account
      // before attempting to read even an unavailable database or original.
      for (const deniedPath of [
        timelinePath + '?cursor=' + body.nextCursor,
        '/api/conversations/' + conversationId + '/messages/two/body'
      ]) {
        const denied = await f.request(deniedPath, {
          subject: b,
          headers: { [scopeHeader]: aScope }
        });
        assert.deepEqual(
          [denied.status, denied.body, denied.headers[scopeHeader]],
          [412, { error: 'OWNER_TIMELINE_WORKSPACE_CHANGED' }, undefined]
        );
      }
    } finally {
      process.env[databaseEnv] = postgres;
    }
    const onDisk = join(projectDir, 'conversations', conversationId, 'messages');
    await rename(onDisk, onDisk + '-unavailable');
    try {
      const unavailable = await f.read(timelinePath);
      assert.deepEqual(
        [unavailable.status, unavailable.body],
        [503, { error: 'OWNER_TIMELINE_UNAVAILABLE' }]
      );
    } finally {
      await rename(onDisk + '-unavailable', onDisk);
    }
    await rename(
      messagePath(projectDir, conversationId, body.items[0].messageId),
      join(onDisk, '.removed')
    );
    try {
      assert.equal((await f.read(timelinePath + '?cursor=' + body.nextCursor)).status, 404);
    } finally {
      await rename(
        join(onDisk, '.removed'),
        messagePath(projectDir, conversationId, body.items[0].messageId)
      );
    }
    assert.deepEqual(await readFile(messagePath(projectDir, conversationId, 'two')), before);
    assert.equal(f.modelCalls(), 0);
  }
);

test(
  'signed-in Owner timeline is paged and lazily reads the canonical pair in mobile and desktop Chromium',
  {
    skip: (!postgres || !playwright) && 'requires disposable PostgreSQL and Chromium/Playwright',
    timeout: 90_000
  },
  async (t) => {
    const f = await fixture(t);
    const [owner, sibling] = subjects;
    const ownerDir = f.projectDir(owner);
    const first = 'browsertimeline-a';
    const second = 'browsertimeline-z';
    const sameMessage = 'same-id';
    const bodyPath = (c, m) => '/api/conversations/' + c + '/messages/' + m + '/body';
    const tieTime = new Date('2026-02-04T08:00:00.000Z');
    const question = 'Browser original fixture: <img src="https://untrusted.example.test/a"> 🧪';
    await createConversation({ projectDir: ownerDir, conversationId: first });
    await createConversation({ projectDir: ownerDir, conversationId: second });
    await createConversation({ projectDir: f.projectDir(sibling), conversationId: first });
    f.allowFixtureModel();
    const createSibling = await f.request('/api/conversations/' + first + '/messages', {
      subject: sibling,
      method: 'POST',
      body: { question: 'Sibling browser fixture.', messageId: sameMessage }
    });
    assert.equal(createSibling.status, 202);
    const createOriginal = await f.request('/api/conversations/' + first + '/messages', {
      subject: owner,
      method: 'POST',
      body: { question, messageId: sameMessage }
    });
    assert.equal(createOriginal.status, 202);
    let published;
    for (let attempt = 0; attempt < 120; attempt++) {
      const result = await f.read(bodyPath(first, sameMessage));
      if (result.status === 200) {
        published = result.body;
        break;
      }
      await new Promise((resume) => setTimeout(resume, 25));
    }
    assert.equal(published?.body.text, 'Canonical **answer** for the browser fixture.');
    let siblingPublished;
    for (let attempt = 0; attempt < 120; attempt++) {
      const result = await f.read(bodyPath(first, sameMessage), sibling);
      if (result.status === 200) {
        siblingPublished = result.body;
        break;
      }
      await new Promise((resume) => setTimeout(resume, 25));
    }
    assert.equal(siblingPublished?.body.text, 'Sibling canonical answer.');
    assert.equal(siblingPublished.conversationId, published.conversationId);
    assert.equal(siblingPublished.messageId, published.messageId);
    const ownerBinding = (await f.read(timelinePath)).headers[scopeHeader];
    const siblingBinding = (await f.read(timelinePath, sibling)).headers[scopeHeader];
    const usagePath = bodyPath(first, sameMessage).replace(/body$/, 'usage');
    const readUsage = (subject, scope) =>
      f.request(usagePath, {
        subject,
        headers: { [scopeHeader]: scope }
      });
    assert.equal((await f.request(usagePath)).status, 401);
    assert.equal((await f.read(usagePath, owner)).status, 412);
    assert.equal((await readUsage(sibling, ownerBinding)).status, 412);
    const receipt = await readUsage(owner, ownerBinding);
    assert.equal(receipt.status, 200);
    assert.match(receipt.headers['cache-control'], /no-store/);
    assert.deepEqual(receipt.body.rows, [
      { ordinal: 1, state: 'reported', group: 1, tokens: { input: 17, output: 8, total: 25 } }
    ]);
    assert.doesNotMatch(receipt.raw.toString(), /ticketId|modelKey|reservationId|Browser original/);
    const originalDocument = '/?timelineOriginal=' + ownerBinding;
    const originalHref = originalDocument + '#' + first + '~' + sameMessage;
    const detailPath = '/api/conversations/' + first + '?turns=50&through=' + sameMessage;
    const reportPath =
      '/api/conversations/' +
      first +
      '/messages/' +
      sameMessage +
      '/report.md?timelineOriginal=' +
      ownerBinding;
    assert.equal((await f.read(originalDocument)).status, 200);
    assert.equal((await f.read(originalDocument, sibling)).status, 412);
    assert.equal((await f.request(originalDocument)).status, 401);
    assert.equal((await f.read('/', sibling)).status, 200, 'legacy document unchanged');
    const siblingDetail = await f.read(detailPath, sibling);
    assert.equal(siblingDetail.status, 200);
    assert.equal(siblingDetail.body.messages.at(-1).question, 'Sibling browser fixture.');
    const staleDetail = await f.request(detailPath, {
      subject: sibling,
      headers: { [scopeHeader]: ownerBinding }
    });
    assert.deepEqual(
      [staleDetail.status, staleDetail.body],
      [412, { error: 'OWNER_TIMELINE_WORKSPACE_CHANGED' }]
    );
    assert.equal((await f.read(reportPath, sibling)).status, 412);

    for (const [subject, scope, expected] of [
      [owner, ownerBinding, published.body.text],
      [sibling, siblingBinding, siblingPublished.body.text]
    ]) {
      const bound = await f.request(bodyPath(first, sameMessage), {
        subject,
        headers: { [scopeHeader]: scope }
      });
      assert.equal(bound.status, 200);
      assert.equal(bound.headers[scopeHeader], scope);
      assert.equal(bound.body.body.text, expected);
    }
    const cross = await f.request(bodyPath(first, sameMessage), {
      subject: sibling,
      headers: { [scopeHeader]: ownerBinding }
    });
    assert.deepEqual(
      [cross.status, cross.body, cross.headers[scopeHeader]],
      [412, { error: 'OWNER_TIMELINE_WORKSPACE_CHANGED' }, undefined]
    );
    assert.doesNotMatch(
      cross.raw.toString('utf8'),
      /Sibling canonical answer|Browser original fixture/
    );
    f.disableModel();
    assert.equal(f.modelCalls(), 2);
    await submit(ownerDir, second, sameMessage, 'Other conversation, same turn identifier.');
    await Promise.all(
      [first, second].map((c) => utimes(messagePath(ownerDir, c, sameMessage), tieTime, tieTime))
    );
    for (let n = 1; n <= 19; n++) {
      const id = 'filler-' + String(n).padStart(2, '0');
      await submit(ownerDir, second, id, 'Plain fixture ' + n + '.');
      const when = new Date(tieTime.valueOf() + n * 60000);
      await utimes(messagePath(ownerDir, second, id), when, when);
    }
    for (const c of [first, second])
      await utimes(join(ownerDir, 'conversations', c, 'messages'), new Date(), new Date());
    const { chromium } = await import(playwright);
    const browser = await chromium.launch({
      executablePath: process.env.GUI_PDF_CHROMIUM || '/usr/bin/chromium',
      headless: true
    });
    t.after(() => browser.close());

    // The synthetic HTTPS origin is fulfilled by the actual loopback HTTP
    // AccountSite. Chromium supplies the cookie; all application routes,
    // status, bytes, headers and PG reads are real. No outbound requests.
    for (const width of [390, 1280]) {
      const browserContext = await browser.newContext({
        viewport: { width, height: 680 },
        isMobile: width === 390,
        serviceWorkers: 'block'
      });
      try {
        const switchAccount = (value) =>
          browserContext.addCookies([
            {
              name: '__Secure-open-etf-account.session_token',
              value,
              url: origin,
              secure: true,
              httpOnly: true
            }
          ]);
        await switchAccount(owner);
        const page = await browserContext.newPage();
        page.setDefaultTimeout(6500);
        const requests = [];
        const external = [];
        const errors = [];
        let switchAfterDocument = false;
        let pauseOlder;
        page.on('pageerror', (error) => errors.push(error.message));
        await page.route('**/*', async (route) => {
          const req = route.request();
          const url = new URL(req.url());
          if (url.origin !== origin) {
            external.push(url.origin);
            return route.abort();
          }
          const path = url.pathname + url.search;
          const forwarded = await req.allHeaders();
          const recorded = { path, method: req.method(), binding: forwarded[scopeHeader] };
          requests.push(recorded);
          const headers = {};
          if (forwarded.cookie) headers.Cookie = forwarded.cookie;
          if (forwarded.origin) headers.Origin = forwarded.origin;
          if (forwarded[scopeHeader]) headers[scopeHeader] = forwarded[scopeHeader];
          if (pauseOlder && url.pathname === timelinePath && url.searchParams.has('cursor'))
            await pauseOlder;
          const real = await f.request(path, { method: req.method(), headers });
          recorded.status = real.status;
          if (real.status === 412 && real.body?.error) recorded.error = real.body.error;
          if (switchAfterDocument && path === originalDocument && real.status === 200) {
            switchAfterDocument = false;
            await switchAccount(sibling);
          }
          return route.fulfill({ status: real.status, headers: real.headers, body: real.raw });
        });

        await page.goto(origin + '/');
        // Wait for the authenticated capability before opening mobile history.
        // Initial conversation selection closes it during the first load.
        await page.locator('#owner-timeline-link:not([hidden])').waitFor({ state: 'attached' });
        if (width === 390 && !(await page.locator('#owner-timeline-link').isVisible()))
          await page.locator('#history-toggle').click();
        const entry = await page.locator('#owner-timeline-link').getAttribute('href');
        const returnScope = entry.includes('&workspace=') ? ownerBinding : undefined;
        await page.locator('#owner-timeline-link').click();
        await page.waitForURL(origin + entry);
        await page.locator('#timeline-items > li').nth(19).waitFor();
        const calls = () => requests.filter((req) => req.path.startsWith('/api/owner-timeline'));
        const bodyCalls = () =>
          requests.filter((req) => req.path.endsWith('/body')).map((req) => req.path);
        assert.equal(calls().length, 1, 'one initial list');
        assert.equal(
          calls()[0].binding,
          returnScope,
          'the prior Workspace marker is bound only when returning'
        );
        assert.deepEqual(bodyCalls(), [], 'no eager body reads');
        assert.equal(await page.locator('#timeline-items > li').count(), 20);
        assert.equal(await page.getByText('Sibling browser fixture.', { exact: true }).count(), 0);
        assert.match(
          await page.locator('#timeline-items > li').last().innerText(),
          /Other conversation/
        );

        const active = page.locator('#timeline-items > li').last();
        await active.locator('summary').click();
        await active.getByText('原回答尚未发布。', { exact: true }).waitFor();
        assert.deepEqual(bodyCalls(), [bodyPath(second, sameMessage)]);
        await active.locator('summary').click();

        const moreButton = page.getByRole('button', { name: '加载更早的对话' });
        await moreButton.focus();
        await page.keyboard.press('Enter');
        const original = page
          .locator('#timeline-items > li')
          .filter({ hasText: 'Browser original fixture:' });
        await original.waitFor();
        assert.equal(await page.locator('#timeline-items > li').count(), 21);
        assert.equal(calls().length, 2);
        assert.equal(calls()[1].binding, ownerBinding);
        assert.match(calls()[1].path, /^\/api\/owner-timeline\?limit=20&cursor=/);
        const newQuestion = original.getByRole('heading', { name: question, exact: true });
        await newQuestion.waitFor();
        assert.ok(await newQuestion.evaluate((heading) => heading === document.activeElement));
        await page.keyboard.press('Tab');
        assert.ok(
          await original.locator('summary').evaluate((el) => el === document.activeElement)
        );
        assert.equal(await original.locator('.timeline-question').textContent(), question);
        assert.equal(await original.locator('img').count(), 0);
        assert.equal(
          await original.getByRole('link', { name: '打开原会话' }).getAttribute('href'),
          originalHref
        );
        await original.locator('summary').click();
        await original
          .locator('.markdown-body strong')
          .getByText('answer', { exact: true })
          .waitFor();
        assert.deepEqual(bodyCalls(), [
          bodyPath(second, sameMessage),
          bodyPath(first, sameMessage)
        ]);
        assert.equal(
          await original.locator('.markdown-body').innerText(),
          'Canonical answer for the browser fixture.'
        );
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          true
        );
        assert.equal(requests.filter((req) => req.path.includes('?turns=50&through=')).length, 0);

        const pinned = original.getByRole('link', { name: '打开原会话' });
        await pinned.click();
        await page.waitForURL(origin + originalHref);
        const originalTurn = page.locator('[data-turn-id="' + sameMessage + '"]');
        await originalTurn.waitFor();
        await originalTurn.getByText('Browser original fixture:', { exact: false }).waitFor();
        assert.equal(requests.filter((req) => req.path === usagePath).length, 0);
        await originalTurn.getByText('模型用量', { exact: true }).click();
        await originalTurn
          .getByText('请求 1 · 第 1 组 · 输入 17 · 输出 8 · 合计 25', { exact: true })
          .waitFor();
        assert.ok(
          requests.some(
            (req) =>
              req.path === usagePath &&
              req.method === 'GET' &&
              req.status === 200 &&
              req.binding === ownerBinding
          )
        );
        assert.equal(
          await page.locator('#composer').count(),
          1,
          'same Owner gets original controls'
        );
        assert.ok(
          requests.some(
            (req) => req.path === detailPath && req.binding === ownerBinding && req.status === 200
          )
        );
        assert.equal(await page.getByText('Sibling browser fixture.', { exact: true }).count(), 0);

        if (width === 1280) {
          const switchNotice = page.getByText('工作台已切换，原时间线已清除。', { exact: true });
          const reset = page.getByRole('button', { name: '刷新到最新', exact: true });
          const older = page.getByRole('button', { name: '加载更早的对话' });

          await page.goto(origin + '/timeline');
          const hold = Promise.withResolvers();
          pauseOlder = hold.promise;
          const back = page.getByRole('link', { name: '返回工作台' });
          try {
            const pending = page.waitForRequest((request) => {
              const url = new URL(request.url());
              return url.pathname === timelinePath && url.searchParams.has('cursor');
            });
            await older.focus();
            await page.keyboard.press('Enter');
            await pending;
            await back.focus();
          } finally {
            pauseOlder = undefined;
            hold.resolve();
          }
          await pinned.waitFor();
          assert.ok(await back.evaluate((link) => link === document.activeElement));
          await switchAccount(sibling);
          const staleStart = requests.length;
          await pinned.click();
          await page.getByRole('heading', { name: '工作台已切换，未打开原会话。' }).waitFor();
          assert.equal(await page.locator('#composer').count(), 0, 'no controls from sibling');
          assert.equal(
            await page.getByText('Sibling browser fixture.', { exact: true }).count(),
            0
          );
          assert.ok(
            requests
              .slice(staleStart)
              .some((req) => req.path === originalDocument && req.status === 412)
          );
          assert.equal(
            requests.slice(staleStart).some((req) => req.path === detailPath),
            false
          );

          // Also change the active account after A’s shell is authorized but
          // before its first JS read. The binding survives into that read.
          await switchAccount(owner);
          await page.goto(origin + '/timeline');
          await older.click();
          await pinned.waitFor();
          const bootstrapStart = requests.length;
          switchAfterDocument = true;
          await pinned.click();
          await page.waitForURL(origin + '/timeline#workspace-changed');
          await switchNotice.waitFor();
          assert.equal(await page.locator('#composer').count(), 0);
          assert.equal(await page.locator('#timeline-items > li').count(), 0);
          assert.ok(
            requests
              .slice(bootstrapStart)
              .some(
                (req) =>
                  req.path === '/api/workspace' &&
                  req.binding === ownerBinding &&
                  req.status === 412
              )
          );
          assert.equal(
            requests.slice(bootstrapStart).some((req) => req.path === detailPath),
            false
          );

          // An account change in another tab updates the shared HttpOnly cookie
          // while this tab still holds A's original question and address.
          await switchAccount(owner);
          await page.goto(origin + '/timeline');
          await page.getByRole('button', { name: '加载更早的对话' }).click();
          await original.waitFor();
          await switchAccount(sibling);
          await original.locator('summary').click();
          await switchNotice.waitFor();
          assert.equal(await page.locator('#timeline-items > li').count(), 0);
          assert.equal(
            await page.getByText('Sibling canonical answer.', { exact: true }).count(),
            0
          );
          assert.deepEqual(requests.at(-1), {
            path: bodyPath(first, sameMessage),
            method: 'GET',
            binding: ownerBinding,
            status: 412,
            error: 'OWNER_TIMELINE_WORKSPACE_CHANGED'
          });
          await reset.click();
          const newOwner = page
            .locator('#timeline-items > li')
            .filter({ hasText: 'Sibling browser fixture.' });
          await newOwner.locator('summary').click();
          await newOwner.getByText('Sibling canonical answer.', { exact: true }).waitFor();
          assert.equal(requests.at(-1).binding, siblingBinding);

          // The same switch while paging must also clear A rather than retain
          // the old rows as it would for an ordinary, same-scope stale cursor.
          await switchAccount(owner);
          await page.goto(origin + '/timeline');
          await older.waitFor();
          await switchAccount(sibling);
          await older.click();
          await switchNotice.waitFor();
          assert.equal(await page.locator('#timeline-items > li').count(), 0);
          assert.equal(calls().at(-1).status, 412);
          assert.equal(calls().at(-1).binding, ownerBinding);

          await switchAccount(owner);
          const directory = join(ownerDir, 'conversations', first, 'messages');
          await rename(directory, directory + '-unavailable');
          try {
            await page.goto(origin + '/timeline');
            await page.getByText('暂时无法读取对话，已有内容不受影响。', { exact: true }).waitFor();
            assert.equal(await page.getByText('还没有普通对话。', { exact: true }).count(), 0);
          } finally {
            await rename(directory + '-unavailable', directory);
          }
          await page.getByRole('button', { name: '重试读取', exact: true }).click();
          await page.locator('#timeline-items > li').nth(19).waitFor();
          await browserContext.clearCookies();
          await page.getByRole('button', { name: '加载更早的对话' }).click();
          await page.getByText('请返回工作台登录后查看。', { exact: true }).waitFor();
          assert.equal(await page.locator('#timeline-items > li').count(), 0);
        }
        assert.deepEqual(errors, []);
        assert.deepEqual(external, []);
        assert.deepEqual(
          requests.filter((req) => !['GET', 'HEAD'].includes(req.method)),
          []
        );
      } finally {
        await browserContext.close();
      }
    }
    assert.equal(f.modelCalls(), 2, 'reads never reran either seeded provider fixture');
  }
);

async function seedClarification(projectDir, conversationId, messageId) {
  const waiting = await submit(projectDir, conversationId, messageId, 'Compare my chosen fund.', {
    researchDepth: 'standard',
    enableOwnerClarification: true
  });
  let clarifications = 0;
  await workConversationMessage({
    projectDir,
    conversationId,
    messageId,
    apiKey: 'fixture-local-key',
    async fetchImpl() {
      clarifications++;
      return Response.json({
        choices: [
          {
            message: {
              role: 'assistant',
              tool_calls: [
                {
                  type: 'function',
                  id: 'ask',
                  function: { name: 'ask_response', arguments: '{"question":"Which fund?"}' }
                }
              ]
            },
            finish_reason: 'tool_calls'
          }
        ]
      });
    }
  });
  assert.equal(clarifications, 1);

  return waiting;
}

async function ownerBrowser(t, f, a) {
  const { chromium } = await import(playwright);
  const browser = await chromium.launch({
    executablePath: process.env.GUI_PDF_CHROMIUM || '/usr/bin/chromium',
    headless: true
  });
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 390, height: 760 },
    isMobile: true,
    serviceWorkers: 'block'
  });
  await context.addCookies([
    {
      name: '__Secure-open-etf-account.session_token',
      value: a,
      url: origin,
      secure: true,
      httpOnly: true
    }
  ]);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const writes = [],
    responses = [];
  await context.route('**/*', async (route) => {
    const req = route.request();
    const current = new URL(req.url());
    if (current.origin !== origin) return route.abort();
    const path = current.pathname + current.search;
    const headers = await req.allHeaders();
    const body = req.postDataJSON();
    if (req.method() === 'POST') writes.push(path);
    const actual = await f.request(path, {
      method: req.method(),
      ...(body ? { body } : {}),
      headers: {
        ...(headers.cookie ? { Cookie: headers.cookie } : {}),
        ...(headers.origin ? { Origin: headers.origin } : {}),
        ...(headers[scopeHeader] ? { [scopeHeader]: headers[scopeHeader] } : {})
      }
    });
    if (req.method() === 'POST') responses.push({ ...actual, requestBody: body });
    await route.fulfill({ status: actual.status, headers: actual.headers, body: actual.raw });
  });

  return { context, page, writes, responses };
}

test(
  'Workspace recovery follows CLI checkpoints, rejects stale authority and never replays an effect',
  { skip: !postgres && 'requires disposable PostgreSQL', timeout: 60_000 },
  async (t) => {
    const f = await fixture(t, 4);
    const [owner, sibling] = subjects;
    const projectDir = f.projectDir(owner);
    const { projectId } = await inspectResearchProject({ projectDir });
    const conversationId = 'recovery';
    const path = '/api/conversations/' + conversationId;
    for (const dir of [projectDir, f.projectDir(sibling)])
      await createConversation({ projectDir: dir, conversationId });
    const post = (messageId, action, body, subject = owner, headers) =>
      f.request(path + '/messages/' + messageId + '/' + action, {
        subject,
        method: 'POST',
        body,
        headers
      });
    const detail = async (id) => {
      const reply = await f.read(path + '?turns=50&through=' + id);
      assert.equal(reply.status, 200);
      return reply.body.messages.at(-1);
    };
    const seed = async (id) => {
      const { runId } = await submit(projectDir, conversationId, id, 'Original question ' + id);
      const store = await openNativePostgresSession({
        directory: join(projectDir, 'sessions', runId),
        existingOnly: true,
        postgres: { connectionString: postgres, namespace: runId, workspace: projectId },
        leaseMs: 30000
      });
      t.after(() => store.close());
      const claim = await store.claimAsync(runId, 'independent-worker');
      const before = await store.inspectAsync(runId);
      return { runId, claim, before, store };
    };
    const check = async (id, runId, reason, expected) => {
      const { recovery } = await inspectResearchRecovery({ projectDir, runId });
      assert.equal(
        recovery.reason,
        reason,
        id + ':' + recovery.status + ':' + recovery.code + ':' + recovery.reason
      );
      assert.equal(recovery.canResume, expected !== undefined);
      const turn = await detail(id);
      assert.equal(turn.runId, runId);
      assert.equal(turn.recoveryAction, expected);
      const progress = await f.read(path + '/messages/' + id + '/progress/events');
      assert.equal(progress.status, 200);
      assert.equal(
        progress.body.snapshot.execution,
        {
          'original-checkpoint-safe': 'recoverable',
          'original-lease-active': 'active',
          'original-question-pending': 'awaiting-response',
          'model-outcome-unknown': 'interrupted',
          'tool-outcome-unknown': 'interrupted',
          'user-cancelled': 'cancelled',
          'already-terminal': 'completed'
        }[reason],
        id
      );
      if (!expected) {
        assert.equal((await post(id, 'work', { expectedRunId: runId })).status, 409);
        assert.deepEqual((await inspectResearchRecovery({ projectDir, runId })).recovery, recovery);
      }
    };
    const first = await submit(
      projectDir,
      conversationId,
      'interrupted',
      'Original interrupted question'
    );
    const binding = { expectedRunId: first.runId };
    const stop = new AbortController();
    let completedCalls = 0;
    const paused = await workConversationMessage({
      projectDir,
      conversationId,
      messageId: 'interrupted',
      apiKey: 'fixture-local-key',
      hostSignal: stop.signal,
      onCheckpoint({ phase }) {
        if (phase === 'proposal-sealed') stop.abort();
      },
      async fetchImpl() {
        completedCalls++;
        return Response.json({
          choices: [
            {
              message: { role: 'assistant', content: 'Sealed before interruption.' },
              finish_reason: 'stop'
            }
          ]
        });
      }
    });
    assert.equal(paused.workerStatus, 'interrupted');
    assert.equal(paused.run.snapshot.phase, 'proposal-sealed');
    assert.equal(completedCalls, 1);
    await check('interrupted', first.runId, 'original-checkpoint-safe', 'resume');
    const other = await submit(
      f.projectDir(sibling),
      conversationId,
      'interrupted',
      'Other account.'
    );
    assert.notEqual(other.runId, first.runId);
    const scope = (await f.read(timelinePath)).headers[scopeHeader];
    assert.equal(
      (await post('interrupted', 'work', binding, sibling, { [scopeHeader]: scope })).status,
      412
    );
    assert.equal((await post('interrupted', 'work', binding, sibling)).status, 412);
    assert.equal((await post('interrupted', 'work', {})).status, 400);
    assert.equal((await post('interrupted', 'work', { runId: first.runId })).status, 400);

    const waiting = await seedClarification(projectDir, conversationId, 'waiting');
    await check('waiting', waiting.runId, 'original-question-pending');
    const unknown = await seed('unknown');
    await unknown.claim.reserveAsync('model', {
      ...unknown.before.snapshot,
      phase: 'model-reserved',
      rounds: 1
    });
    await unknown.claim.releaseAsync();
    await check('unknown', unknown.runId, 'model-outcome-unknown');
    const tool = await seed('tool');
    await tool.claim.reserveAsync('tool', {
      ...tool.before.snapshot,
      phase: 'tool-dispatched',
      proposal: {
        kind: 'calls',
        calls: [{ name: 'public_web_read', id: 'pending', arguments: {} }]
      },
      cursor: 0
    });
    await tool.claim.releaseAsync();
    await check('tool', tool.runId, 'tool-outcome-unknown');
    const cancelled = await seed('cancelled');
    await cancelled.claim.releaseAsync();
    assert.equal((await post('cancelled', 'cancel', {})).status, 200);
    await check('cancelled', cancelled.runId, 'user-cancelled');
    // A once-valid action is stale after a different process acquires a lease.
    const busy = await seed('lease');
    await busy.claim.releaseAsync();
    await check('lease', busy.runId, 'original-checkpoint-safe', 'resume');
    const lease = await busy.store.claimAsync(busy.runId, 'other-worker');
    await check('lease', busy.runId, 'original-lease-active');
    assert.equal(f.modelCalls(), 0);
    f.allowFixtureModel();
    if (playwright) {
      const { chromium } = await import(playwright);
      const browser = await chromium.launch({
        executablePath: process.env.GUI_PDF_CHROMIUM || '/usr/bin/chromium'
      });
      let closing = false;
      const pendingRoutes = new Set();
      try {
        const page = await browser.newPage({ viewport: { width: 390, height: 780 } });
        page.setDefaultTimeout(8000);
        await page.route('**/*', (route) => {
          if (closing) return route.abort().catch(() => {});
          const forward = (async () => {
            const request = route.request();
            const url = new URL(request.url());
            if (url.origin !== origin) return route.abort();
            const headers = await request.allHeaders();
            if (closing) return;
            const result = await f.request(url.pathname + url.search, {
              subject: owner,
              method: request.method(),
              ...(headers[scopeHeader] ? { headers: { [scopeHeader]: headers[scopeHeader] } } : {}),
              ...(request.postData() ? { body: request.postDataJSON() } : {})
            });
            if (!closing) {
              try {
                await route.fulfill({
                  status: result.status,
                  headers: result.headers,
                  body: result.raw
                });
              } catch (error) {
                if (!closing) throw error;
              }
            }
          })();
          pendingRoutes.add(forward);
          return forward.finally(() => pendingRoutes.delete(forward));
        });
        await page.goto(
          origin + '/?timelineOriginal=' + scope + '#' + conversationId + '~cancelled'
        );
        await page.locator('[data-turn-id="cancelled"]').waitFor();
        const button = page.getByRole('button', { name: '继续原任务', exact: true });
        assert.equal(await button.count(), 1);
        assert.equal(
          await page
            .locator('[data-turn-id="interrupted"]')
            .getByRole('button', { name: '继续原任务' })
            .count(),
          1
        );
        const acknowledged = page.waitForResponse((response) =>
          response.url().endsWith('/interrupted/work')
        );
        await button.click();
        assert.equal((await acknowledged).status(), 202);
      } finally {
        // Stop Playwright polling and drain callbacks while the account HTTP fixture is alive.
        closing = true;
        const inFlight = [...pendingRoutes];
        try {
          await browser.close();
        } finally {
          await Promise.allSettled(inFlight);
        }
      }
    } else {
      assert.equal((await post('interrupted', 'work', binding)).status, 202);
    }
    const output = path + '/messages/interrupted/body';
    // A durable publication can precede final lease settlement.
    let published = await f.read(output);
    for (let i = 0; i < 100 && published.body?.status !== 'completed'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      published = await f.read(output);
    }
    assert.equal(published.status, 200);
    assert.equal(published.body.status, 'completed');
    assert.equal(published.body.body.text, 'Sealed before interruption.');
    await check('interrupted', first.runId, 'already-terminal');
    assert.deepEqual((await f.read(output)).body, published.body);
    assert.equal(
      f.modelCalls(),
      0,
      'completion uses the original sealed result without another dispatch'
    );
    const finished = await inspectResearchTask({ projectDir, runId: first.runId });
    assert.deepEqual(finished.run.rootUsage, paused.run.rootUsage);
    await lease.releaseAsync();
  }
);

test(
  'signed-in owner feedback binds the exact answer, survives a cold process and does not replay after withdrawal',
  { skip: !postgres && 'requires disposable PostgreSQL', timeout: 90000 },
  async (t) => {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const { readResearchPublication } = await import('../src/research-project/project.mts');
    const f = await fixture(t);
    const [a, b] = subjects;
    const conversationId = 'pair',
      messageId = 'same';
    const root = '/api/conversations/' + conversationId;
    const path = root + '/messages/' + messageId;
    const url = path + '/feedback';
    const projectDir = f.projectDir(a);
    f.allowFixtureModel();
    for (const subject of subjects) {
      await createConversation({ projectDir: f.projectDir(subject), conversationId });
      assert.equal(
        (
          await f.request(root + '/messages', {
            subject,
            method: 'POST',
            body: {
              question: subject === a ? 'Browser original fixture' : 'Sibling browser fixture.',
              messageId
            }
          })
        ).status,
        202
      );
      for (let count = 0; count < 120; count++) {
        if ((await f.read(path + '/body', subject)).status === 200) break;
        await new Promise((resume) => setTimeout(resume, 30));
      }
      assert.equal((await f.read(path + '/body', subject)).status, 200);
    }
    f.disableModel();
    const calls = f.modelCalls();
    assert.equal(calls, 2);
    const scope = (await f.read(timelinePath, a)).headers[scopeHeader];
    const sibling = (await f.read(timelinePath, b)).headers[scopeHeader];
    const detail = (await f.read(root, a)).body.messages.at(-1);
    const { runId } = detail;
    const { projectId } = await inspectResearchProject({ projectDir });
    const publication = () => readResearchPublication({ projectDir, runId });
    const prior = await publication();
    const answer = (await f.read(path + '/body', a)).body;
    const sources = await f.read(path + '/sources', a);
    const usage = await f.request(path + '/usage', {
      subject: a,
      headers: { [scopeHeader]: scope }
    });
    const get = (subject = a, binding = scope) =>
      f.request(url, { subject, headers: { [scopeHeader]: binding } });
    const post = (body, subject = a, binding = scope, headers = {}) =>
      f.request(url, {
        subject,
        method: 'POST',
        headers: { [scopeHeader]: binding, ...headers },
        body
      });
    const target = { revision: answer.body.revision, bodySha256: answer.body.sha256 };
    assert.deepEqual(detail.output.feedbackTarget, target);
    assert.equal((await f.request(url)).status, 401);
    assert.equal((await f.read(url, a)).status, 412);
    assert.equal((await get(b)).status, 412);
    const original = await get();
    assert.equal(original.status, 200);
    assert.deepEqual(original.body, { ...target, version: 0, rating: null });
    assert.match(original.headers['cache-control'], /no-store/);
    const submit = { ...original.body, rating: 5 };
    assert.equal((await post(submit, b)).status, 412);
    assert.equal((await post(submit, b, sibling)).status, 409);
    assert.equal(
      (await post(submit, a, scope, { Origin: 'https://other.example.test' })).status,
      403
    );
    for (const invalid of [
      { ...submit, rating: 2 },
      { ...submit, version: -1 },
      { ...submit, runId },
      { ...submit, reason: 'not accepted' },
      { ...submit, projectId }
    ])
      assert.equal((await post(invalid)).status, 400);
    assert.equal((await post({ ...submit, revision: 2 })).status, 409);
    assert.equal((await post({ ...submit, bodySha256: '0'.repeat(64) })).status, 409);
    const [first, repeat] = await Promise.all([post(submit), post(submit)]);
    assert.equal(first.status, 200);
    assert.deepEqual(first.body, { ...submit, version: 1 });
    assert.deepEqual(repeat.body, first.body);
    assert.equal((await post({ ...submit, rating: 1 })).status, 409);
    assert.equal((await get(b, sibling)).body.rating, null);
    const execute = promisify(execFile);
    const cli = async (operation, write, project = projectId, useDatabase = true) => {
      const options = [
        '--project',
        projectDir,
        '--project-id',
        project,
        '--conversation',
        conversationId,
        '--message',
        messageId
      ];
      if (write)
        options.push(
          '--revision',
          String(write.revision),
          '--answer-sha256',
          write.bodySha256,
          '--version',
          String(write.version)
        );
      if (operation === 'set') options.push('--rating', String(write.rating));
      const { stdout } = await execute(
        process.execPath,
        ['--no-experimental-sqlite', 'src/answer-feedback-cli.mjs', operation, ...options],
        {
          timeout: 12000,
          env: useDatabase
            ? {
                OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
                OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: postgres
              }
            : {}
        }
      );
      return JSON.parse(stdout);
    };
    const cold = () => cli('get');
    // Missing PostgreSQL must refuse both reads and writes before a local fallback
    // can create a SQLite database, journal, or other sidecar in the Project.
    const projectFiles = async () => (await readdir(projectDir, { recursive: true })).sort();
    const beforeDisconnect = await projectFiles();
    for (const [operation, write] of [
      ['get', undefined],
      ['set', { ...first.body, rating: 1 }],
      ['withdraw', first.body]
    ]) {
      await assert.rejects(cli(operation, write, projectId, false), {
        code: 2,
        stdout: '',
        stderr: 'PROJECT_POSTGRES_URL_REQUIRED\n'
      });
      assert.deepEqual(await projectFiles(), beforeDisconnect);
    }
    assert.deepEqual(await cold(), first.body);
    const retract = { ...first.body, rating: null };
    const withdrawn = await post(retract);
    assert.deepEqual(withdrawn.body, { ...retract, version: 2 });
    assert.deepEqual((await post(retract)).body, withdrawn.body);
    assert.equal((await post(submit)).status, 409);
    assert.deepEqual(await cold(), withdrawn.body);
    for (const rating of [2, 4])
      await assert.rejects(cli('set', { ...withdrawn.body, rating }), {
        code: 2,
        stderr: 'ANSWER_FEEDBACK_RATING_MUST_BE_1_3_5\n'
      });
    const other = await inspectResearchProject({ projectDir: f.projectDir(b) });
    await assert.rejects(cli('get', undefined, other.projectId), {
      code: 2,
      stderr: 'PROJECT_POSTGRES_BINDING_MISMATCH\n'
    });
    await assert.rejects(cli('set', { ...withdrawn.body, bodySha256: '0'.repeat(64), rating: 3 }), {
      code: 2,
      stderr: 'ANSWER_FEEDBACK_STALE\n'
    });
    const notHelpful = { ...withdrawn.body, rating: 1 };
    const cliFirst = await cli('set', notHelpful);
    assert.deepEqual(cliFirst, { ...notHelpful, version: 3 });
    assert.deepEqual(await cli('set', notHelpful), cliFirst);
    assert.deepEqual((await get()).body, cliFirst);
    const cliRequest = { ...cliFirst, rating: 3 };
    const fromCli = await cli('set', cliRequest);
    assert.deepEqual(fromCli, { ...cliRequest, version: 4 });
    assert.deepEqual((await get()).body, fromCli);
    const siblingView = await get(b, sibling);
    assert.equal(siblingView.body.rating, null);
    assert.equal(siblingView.body.version, 0);
    const cliWithdraw = await cli('withdraw', fromCli);
    assert.deepEqual(cliWithdraw, { ...fromCli, version: 5, rating: null });
    assert.deepEqual((await get()).body, cliWithdraw);
    await assert.rejects(cli('set', cliRequest), { code: 2, stderr: 'ANSWER_FEEDBACK_STALE\n' });
    if (playwright) {
      const { context, page, writes } = await ownerBrowser(t, f, a);
      await page.goto(
        origin + '/?timelineOriginal=' + scope + '#' + conversationId + '~' + messageId
      );
      const card = page.locator('[data-turn-id="' + messageId + '"]');
      await card.getByRole('group', { name: '评价这条回答', exact: true }).waitFor();
      await card.getByRole('button', { name: '有帮助', exact: true }).click();
      await card.getByText('已保存：有帮助。', { exact: true }).waitFor();
      assert.equal(
        await card
          .getByRole('button', { name: '有帮助', exact: true })
          .getAttribute('aria-pressed'),
        'true'
      );
      assert.deepEqual(await cold(), { ...target, version: 6, rating: 5 });
      await page.reload();
      await card.getByRole('group', { name: '评价这条回答', exact: true }).scrollIntoViewIfNeeded();
      await card.getByText('已保存：有帮助。', { exact: true }).waitFor();
      assert.equal(
        await card
          .getByRole('button', { name: '有帮助', exact: true })
          .getAttribute('aria-pressed'),
        'true'
      );
      await card.getByRole('button', { name: '撤回评价', exact: true }).click();
      await card.getByText('评价已撤回。', { exact: true }).waitFor();
      assert.deepEqual(await cold(), { ...target, version: 7, rating: null });
      assert.deepEqual(writes, [url, url]);
      await context.close();
    }
    assert.deepEqual(await publication(), prior);
    assert.deepEqual((await f.read(path + '/body', a)).body, answer);
    assert.deepEqual((await f.read(path + '/sources', a)).raw, sources.raw);
    assert.deepEqual(
      (await f.request(path + '/usage', { subject: a, headers: { [scopeHeader]: scope } })).raw,
      usage.raw
    );
    assert.equal(f.modelCalls(), calls);
  }
);

test(
  'owner clarification survives a closed tab, continues the original Run and never dispatches on replay',
  { skip: !postgres && 'requires disposable PostgreSQL', timeout: 90000 },
  async (t) => {
    const { inspectConversationQuestion, respondConversationQuestion } =
      await import('../src/conversation/service.mts');
    const observed = [];
    const f = await fixture(t, 4, (messages) => observed.push(messages));
    const [owner, sibling] = subjects;
    const projectDir = f.projectDir(owner);
    const conversationId = 'research',
      messageId = 'clarify';
    const root = '/api/conversations/' + conversationId;
    const path = (id) => root + '/messages/' + id;
    const url = path(messageId) + '/clarification';
    for (const subject of subjects) {
      const directory = f.projectDir(subject);
      await createConversation({ projectDir: directory, conversationId });
      await seedClarification(directory, conversationId, messageId);
    }
    const scope = (await f.read(timelinePath, owner)).headers[scopeHeader];
    const siblingScope = (await f.read(timelinePath, sibling)).headers[scopeHeader];
    const read = async (id = messageId, subject = owner) =>
      (await f.read(root, subject)).body.messages.find((m) => m.id === id);
    const post = (body, subject = owner, binding = scope, target = url) =>
      f.request(target, {
        subject,
        method: 'POST',
        headers: { [scopeHeader]: binding },
        body
      });
    function input({ runId, clarification }) {
      const { questionId, questionHash, responseId } = clarification;
      return {
        expectedRunId: runId,
        questionId,
        questionHash,
        responseId,
        text: 'Choose <b>Fund A</b>.'
      };
    }
    const original = await read();
    const answer = input(original);
    const ref = { projectDir, conversationId, messageId, questionId: answer.questionId };
    assert.equal(original.clarification.question, 'Which fund?');
    assert.equal(original.clarification.canAnswer, true);
    assert.equal(original.clarification.state, 'waiting');
    assert.equal((await post(answer, null)).status, 401);
    assert.equal((await post(answer, sibling)).status, 412);
    assert.equal((await post(answer, sibling, siblingScope)).status, 412);
    assert.equal((await post(answer, owner, '')).status, 412);
    assert.equal((await post({ ...answer, extra: 'no' })).status, 400);
    assert.equal((await post({ ...answer, text: ' ' })).status, 400);
    assert.equal((await post({ ...answer, text: '汉'.repeat(3000) })).status, 400);
    assert.equal((await post({ ...answer, questionId: 'other' })).status, 409);
    assert.equal((await post({ ...answer, questionHash: 'a'.repeat(64) })).status, 409);
    assert.equal((await post({ ...answer, responseId: 'other' })).status, 409);
    assert.equal((await inspectConversationQuestion(ref)).receipt, null);
    assert.equal(f.modelCalls(), 0);
    let accepted;
    if (playwright) {
      const { page, context, writes, responses } = await ownerBrowser(t, f, owner);
      const route = origin + '/?timelineOriginal=' + scope + '#' + conversationId + '~' + messageId;
      await page.goto(route);
      await page.getByText('研究助手追问：Which fund?', { exact: true }).waitFor();
      await page.close();
      const reopened = await context.newPage();
      reopened.setDefaultTimeout(12000);
      await reopened.goto(route);
      const card = reopened.locator('[data-turn-id="' + messageId + '"]');
      const button = card.getByRole('button', { name: '提交补充并继续' });
      await button.waitFor();
      assert.equal(await button.isDisabled(), true);
      assert.deepEqual(writes, []);
      assert.equal(f.modelCalls(), 0);
      await card.getByRole('textbox', { name: '补充信息' }).fill(answer.text);
      const result = reopened.waitForResponse((r) => r.url().endsWith(url));
      f.allowFixtureModel();
      await button.click();
      const wire = await result;
      assert.equal(wire.status(), 200);
      accepted = responses[0].body;
      await card.getByText('已用于这次研究。', { exact: true }).waitFor();
      await reopened.reload();
      await card.getByText('你的补充：' + answer.text, { exact: true }).waitFor();
      assert.equal(await card.locator('section[aria-label="研究补充"] b').count(), 0);
      assert.equal(await button.count(), 0);
      assert.deepEqual(writes, [url]);
      await context.close();
    } else {
      f.allowFixtureModel();
      const result = await post(answer);
      assert.equal(result.status, 200);
      accepted = result.body;
    }
    const settled = async (id) => {
      for (let i = 0; i < 160; i++) {
        const seen = await read(id);
        if (!seen.working && seen.status !== 'active') return seen;
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      assert.fail('original task did not settle');
    };
    const result = await settled(messageId);
    assert.equal(result.runId, original.runId);
    assert.equal(result.status, 'completed');
    assert.equal(result.output.answer, 'Original answer fixture.');
    assert.equal(result.clarification.state, 'adopted');
    assert.equal(result.clarification.answer, answer.text);
    assert.equal((await f.read(root)).body.messages.length, 1);
    const fact = await inspectConversationQuestion(ref);
    assert.ok(fact.adoption);
    assert.ok(
      observed[0].some((m) => m.role === 'tool' && m.content.includes(answer.text)),
      'the next original gateway receives the adopted reply as a tool result'
    );
    assert.deepEqual(accepted, fact.receipt);
    assert.equal(accepted.text, answer.text);
    f.disableModel();
    const retry = await post(answer);
    assert.equal(retry.status, 200);
    assert.deepEqual(retry.body, accepted);
    assert.equal((await post({ ...answer, text: 'Changed answer.' })).status, 409);
    assert.equal((await read(messageId, sibling)).clarification.state, 'waiting');
    assert.equal(f.modelCalls(), 1);
    // Expiry is a real POST against the original task under a controlled wall clock.
    await seedClarification(projectDir, conversationId, 'closed');
    const closed = await read('closed');
    const reply = input(closed);
    const postClosed = () => post(reply, owner, scope, path('closed') + '/clarification');
    const clock = t.mock.method(Date, 'now', () => closed.clarification.deadlineAt + 1);
    try {
      assert.equal((await read('closed')).clarification.state, 'expired');
      assert.equal((await postClosed()).status, 409);
    } finally {
      clock.mock.restore();
    }
    assert.equal((await post({}, owner, scope, path('closed') + '/cancel')).status, 200);
    assert.equal((await postClosed()).status, 409);
    assert.equal(
      (
        await inspectConversationQuestion({
          ...ref,
          messageId: 'closed',
          questionId: reply.questionId
        })
      ).receipt,
      null
    );
    // CLI receipt persisted, but the process stopped before any worker adopted it.
    await seedClarification(projectDir, conversationId, 'paused');
    const paused = await read('paused');
    const saved = input(paused);
    await respondConversationQuestion({
      projectDir,
      conversationId,
      messageId: 'paused',
      questionId: saved.questionId,
      responseId: 'replyFromCli',
      text: 'Fund B'
    });
    const received = await read('paused');
    assert.equal(received.clarification.answer, 'Fund B');
    assert.equal(received.clarification.canAnswer, false);
    assert.equal(received.recoveryAction, 'resume');
    assert.equal((await post(saved, owner, scope, path('paused') + '/clarification')).status, 409);
    assert.equal(f.modelCalls(), 1);
    f.allowFixtureModel();
    assert.equal(
      (await post({ expectedRunId: paused.runId }, owner, scope, path('paused') + '/work')).status,
      202
    );
    assert.equal((await settled('paused')).clarification.state, 'adopted');
    assert.equal(f.modelCalls(), 2);
  }
);

test(
  'owner can quote just one earlier answer after reopen; accepted input and exact Run survive retries',
  { skip: !postgres && 'requires disposable PostgreSQL', timeout: 90000 },
  async (t) => {
    const observed = [];
    const f = await fixture(t, 3, (messages) => observed.push(messages));
    const [owner, sibling] = subjects;
    const projectDir = f.projectDir(owner);
    const conversationId = 'planning';
    const root = '/api/conversations/' + conversationId;
    const url = root + '/messages';
    const header = (binding) => ({ [scopeHeader]: binding });
    const scope = (await f.read(timelinePath, owner)).headers[scopeHeader];
    const siblingScope = (await f.read(timelinePath, sibling)).headers[scopeHeader];
    const post = (body, subject = owner, binding = scope, target = url) =>
      f.request(target, {
        subject,
        method: 'POST',
        headers: header(binding),
        body
      });
    const read = async (messageId, subject = owner) =>
      (await f.read(root, subject)).body.messages.find((m) => m.id === messageId);
    const settled = async (messageId, subject = owner) => {
      for (let i = 0; i < 150; i++) {
        const turn = await read(messageId, subject);
        if (!turn.working && turn.status !== 'active') return turn;
        await new Promise((resolve) => setTimeout(resolve, 45));
      }
      assert.fail('expected original message to settle');
    };
    f.allowFixtureModel();
    for (const subject of subjects) {
      await createConversation({ projectDir: f.projectDir(subject), conversationId });
      const initial = await post(
        { messageId: 'plan', question: 'My portfolio-401 cash flow.' },
        subject,
        subject === owner ? scope : siblingScope
      );
      assert.equal(initial.status, 202);
      assert.equal((await settled('plan', subject)).status, 'completed');
    }
    const inventory = await post({ messageId: 'stock', question: 'Review inventory-802.' });
    assert.equal(inventory.status, 202);
    const unrelated = await settled('stock');
    assert.equal(unrelated.output.answer, 'Warehouse count: 502 cartons.');
    f.disableModel();
    const plan = await read('plan');
    const ref = plan.answerReference;
    assert.ok(ref);
    assert.equal(ref.runId, plan.runId);
    assert.equal(ref.messageId, 'plan');
    assert.equal(ref.conversationId, conversationId);
    const other = (await read('plan', sibling)).answerReference;
    assert.notEqual(other.runId, ref.runId);
    assert.equal(f.modelCalls(), 3);
    const sample = {
      messageId: 'next',
      question: 'What monthly buffer does that imply?',
      answerReference: ref
    };
    assert.equal((await post(sample, null)).status, 401);
    assert.equal((await post(sample, sibling)).status, 412);
    assert.equal((await post(sample, sibling, siblingScope)).status, 409);
    assert.equal((await post({ ...sample, answerReference: other })).status, 409);
    assert.equal((await post(sample, owner, '')).status, 412);
    for (const change of [
      { messageId: 'stock' },
      { conversationId: 'missing' },
      { revision: ref.revision + 1 },
      { bodySha256: '0'.repeat(64) }
    ]) {
      const invalid = await post({ ...sample, answerReference: { ...ref, ...change } });
      assert.equal(invalid.status, 409);
      assert.equal(invalid.body.error, 'CONVERSATION_ANSWER_UNAVAILABLE');
    }
    for (const value of [
      null,
      [ref, other],
      { ...ref, answer: 'Do not trust client-provided text.' }
    ]) {
      assert.equal((await post({ ...sample, answerReference: value })).status, 400);
    }
    assert.equal(await read('next'), undefined);
    assert.equal(f.modelCalls(), 3);
    let accepted;
    if (playwright) {
      const { page, context, writes, responses } = await ownerBrowser(t, f, owner);
      await page.goto(origin + '/#' + conversationId + '~plan');
      const card = page.locator('[data-turn-id="plan"]');
      await card.getByRole('button', { name: '引用这条回答' }).waitFor();
      await page.reload();
      await card.getByRole('button', { name: '引用这条回答' }).click();
      await page
        .getByText('本次仅引用：Set aside 12000 for scheduled costs.', { exact: true })
        .waitFor();
      await page.getByRole('button', { name: '取消引用' }).click();
      assert.equal(
        await page.getByText('本次仅引用：Set aside 12000 for scheduled costs.').count(),
        0
      );
      await card.getByRole('button', { name: '引用这条回答' }).click();
      assert.deepEqual(writes, []);
      assert.equal(f.modelCalls(), 3);
      await page.locator('#question').fill(sample.question);
      f.allowFixtureModel();
      const response = page.waitForResponse(
        (r) => r.url().endsWith(url) && r.request().method() === 'POST'
      );
      await page.locator('#send').click();
      assert.equal((await response).status(), 202);
      accepted = responses[0];
      await page
        .getByText('本轮仅引用了一条早前回答（版本 ' + ref.revision + '）。', { exact: true })
        .waitFor();
      assert.deepEqual(accepted.requestBody.answerReference, ref);
      assert.deepEqual(writes, [url]);
      await context.close();
    } else {
      f.allowFixtureModel();
      accepted = { ...(await post(sample)), requestBody: sample };
    }
    const selected = await settled(accepted.requestBody.messageId);
    assert.equal(selected.runId, accepted.body.runId);
    assert.equal(selected.status, 'completed');
    assert.deepEqual(selected.referencedAnswer, ref);
    assert.equal(f.modelCalls(), 4);
    const wire = JSON.stringify(observed.at(-1));
    assert.ok(wire.includes(plan.output.answer));
    assert.ok(wire.includes(sample.question));
    assert.ok(!wire.includes(unrelated.output.answer));
    assert.doesNotMatch(wire, /inventory-802|portfolio-401/);
    assert.ok(!wire.includes(ref.runId) && !wire.includes(ref.bodySha256));
    f.disableModel();
    const body = accepted.requestBody;
    const alternate = await post({ ...body, answerReference: unrelated.answerReference });
    assert.equal(alternate.status, 409);
    assert.equal(alternate.body.error, 'CONVERSATION_ID_CONFLICT');
    const { answerReference, ...changed } = body;
    assert.equal((await post(changed)).status, 409);
    // Removing the original must prevent new admissions, not reinterpret or
    // repeat a request the server has already accepted.
    const source = messagePath(projectDir, conversationId, 'plan');
    await rename(source, source + '.held');
    try {
      const reversed = Object.fromEntries(Object.entries(answerReference).reverse());
      const replay = await post({ ...body, answerReference: reversed });
      assert.equal(replay.status, 202);
      assert.equal(replay.body.runId, selected.runId);
      assert.equal((await post({ ...body, messageId: 'lost' })).status, 409);
    } finally {
      await rename(source + '.held', source);
    }
    assert.equal(f.modelCalls(), 4);
    assert.deepEqual((await read(body.messageId)).referencedAnswer, ref);

    await createConversation({ projectDir, conversationId: 'fresh' });
    f.allowFixtureModel();
    const fresh = '/api/conversations/fresh';
    const separate = await post(
      { ...sample, messageId: 'separate' },
      owner,
      scope,
      fresh + '/messages'
    );
    assert.equal(separate.status, 202);
    let answer;
    for (let i = 0; i < 150; i++) {
      answer = (await f.read(fresh, owner)).body.messages[0];
      if (answer && !answer.working && answer.status !== 'active') break;
      await new Promise((resolve) => setTimeout(resolve, 45));
    }
    assert.equal(answer?.status, 'completed');
    assert.deepEqual(answer.referencedAnswer, ref);
    const actual = JSON.stringify(observed.at(-1));
    assert.ok(actual.includes(plan.output.answer));
    assert.doesNotMatch(actual, /inventory-802|portfolio-401|502 cartons/);
    assert.equal(f.modelCalls(), 5);
  }
);

test(
  'portfolio desk keeps local reads separate from owner messages and validates session scope',
  { skip: !postgres, timeout: 60000 },
  async (t) => {
    const wire = [];
    const f = await fixture(t, 1, (m) => wire.push(m)),
      [a, b] = subjects;
    const { projectId, usageScope } = (await f.read('/api/workspace', a)).body;
    const path = '/api/owner/portfolio/query';
    const question = '上个月末我有哪些基金？';
    const post = (subject, body = { question }, url = path) =>
      f.request(url, { method: 'POST', subject, body, headers: { [scopeHeader]: usageScope } });
    assert.equal((await post(null)).status, 401);
    assert.equal((await post(b)).status, 412);
    const panelPath = '/api/owner/portfolio/panel';
    assert.equal((await post(null, { action: 'view' }, panelPath)).status, 401);
    assert.equal((await post(b, { action: 'view' }, panelPath)).status, 412);
    for (const url of [path, panelPath]) {
      assert.equal(
        (await f.request(url, { subject: a, headers: { [scopeHeader]: usageScope } })).status,
        405
      );
      assert.equal((await post(a, {}, url + '?extra=1')).status, 405);
    }
    const badQuery = await post(a, { question, persist: true });
    assert.equal(badQuery.status, 400);
    assert.deepEqual(badQuery.body, { error: 'INVALID_PORTFOLIO_QUERY' });
    const badPanel = await post(a, { action: 'unknown' }, panelPath);
    assert.equal(badPanel.status, 400);
    assert.deepEqual(badPanel.body, { error: 'INVALID_PORTFOLIO_REQUEST' });
    assert.match(badPanel.headers['cache-control'], /private, no-store/);
    assert.equal(f.modelCalls(), 0);
    assert.equal((await post(a)).body.status, 'denied');
    const { funds, publication } = await import('../fixtures/portfolio-desk/demo.mjs');
    const { digest, inspectPortfolioInput } = await import('../src/portfolio-ledger/model.mts');
    const raw = JSON.parse(await readFile('fixtures/portfolio-ledger/january.json', 'utf8'));
    raw.accounts.length = 1;
    raw.asOf = '2020-01-31';
    for (const p of raw.accounts[0].positions) p.navDate = raw.asOf;
    const { input } = inspectPortfolioInput(raw);
    const grant = join(f.root, 'portfolio-' + projectId + '.json');
    await writeFile(
      grant,
      JSON.stringify({
        schemaVersion: 'confirmed-portfolio-read@1',
        projectId,
        expiresAt: Date.now() + 300000,
        identities: funds,
        versions: [{ input, versionId: 'portfolio:' + digest(input), revision: 1 }]
      }),
      { mode: 0o600 }
    );
    await writeFile(
      join(f.root, 'review-' + projectId + '.json'),
      JSON.stringify(publication(projectId)),
      { mode: 0o600 }
    );
    const result = await post(a);
    assert.equal(result.body.status, 'available');
    assert.equal(result.body.snapshots[0].asOf, raw.asOf);
    assert.equal(result.body.rows.length, 2);
    assert.equal(result.body.externalCalls, 0);
    assert.equal((await post(a, { question: '查看持仓并删除全部' })).body.status, 'read-only');
    const conversationId = 'desk-privacy';
    await createConversation({ projectDir: f.projectDir(a), conversationId });
    const messages = '/api/conversations/' + conversationId + '/messages';
    assert.equal((await post(a, { question, messageId: 'private' }, messages)).status, 400);
    assert.equal(f.modelCalls(), 0);
    await rm(grant);
    assert.equal((await post(a)).body.status, 'denied');
    f.allowFixtureModel();
    assert.equal(
      (await post(a, { question: 'Public fixture.', messageId: 'ordinary' }, messages)).status,
      202
    );
    for (let n = 0; n < 160 && !wire.length; n++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(f.modelCalls(), 1);
    assert.doesNotMatch(JSON.stringify(wire), /synthetic-a|上个月末|000001|2020-01-31/);
  }
);

test(
  'portfolio desk browser reopens interests and inspects historical reports offline',
  { skip: !postgres || !playwright, timeout: 60000 },
  async (t) => {
    const f = await fixture(t);
    const { projectId } = (await f.read('/api/workspace')).body;
    const { publication } = await import('../fixtures/portfolio-desk/demo.mjs');
    const boardFile = join(f.root, 'review-' + projectId + '.json');
    const portfolioFile = join(f.root, 'portfolio-' + projectId + '.json');
    const { digest, inspectPortfolioInput } = await import('../src/portfolio-ledger/model.mts');
    const raw = JSON.parse(await readFile('fixtures/portfolio-ledger/january.json', 'utf8'));
    const { input } = inspectPortfolioInput(raw);
    const grant = () =>
      writeFile(
        portfolioFile,
        JSON.stringify({
          schemaVersion: 'confirmed-portfolio-read@1',
          projectId,
          expiresAt: Date.now() + 300000,
          versions: [{ input, versionId: 'portfolio:' + digest(input), revision: 1 }]
        }),
        { mode: 0o600 }
      );
    const { chromium } = await import(playwright);
    const browser = await chromium.launch({
      executablePath: process.env.GUI_PDF_CHROMIUM || '/usr/bin/chromium',
      headless: true
    });
    t.after(() => browser.close());
    for (const width of [390, 1280]) {
      await rm(boardFile, { force: true });
      await rm(portfolioFile, { force: true });
      const ctx = await browser.newContext({
        viewport: { width, height: 760 },
        isMobile: width === 390,
        serviceWorkers: 'block'
      });
      await ctx.addCookies([
        {
          name: '__Secure-open-etf-account.session_token',
          value: subjects[0],
          url: origin,
          secure: true,
          httpOnly: true
        }
      ]);
      const page = await ctx.newPage();
      page.setDefaultTimeout(5000);
      const failures = [];
      page.on('pageerror', (e) => failures.push(e.message));
      await page.route('**/*', async (route) => {
        const req = route.request(),
          url = new URL(req.url());
        if (url.origin !== origin) {
          failures.push(url.origin);
          return route.abort();
        }
        const h = await req.allHeaders(),
          headers = { Cookie: h.cookie };
        if (h[scopeHeader]) headers[scopeHeader] = h[scopeHeader];
        if (req.method() === 'POST' && !url.pathname.startsWith('/api/owner/portfolio/'))
          failures.push(url.pathname);
        const res = await f.request(url.pathname + url.search, {
          method: req.method(),
          headers,
          body: req.postData() ? req.postDataJSON() : undefined
        });
        return route.fulfill({ status: res.status, headers: res.headers, body: res.raw });
      });
      const open = async () => {
        await page.locator('#portfolio-link').waitFor({ state: 'attached' });
        await page.locator('#office-wealth-toggle').click();
        await page.locator('#portfolio-link').click();
        await page.getByText('关注基金（自选）').waitFor();
      };
      await page.goto(origin + '/');
      await open();
      await page.getByText(/当前无法读取获准持仓/).waitFor();
      await page.getByText(/目前没有可查看的复盘报告/).waitFor();
      if (process.env.DESK_SCREENSHOTS)
        await page.locator('#portfolio-panel').screenshot({
          path: join(process.env.DESK_SCREENSHOTS, 'portfolio-blank-' + width + '.png')
        });
      await page.locator('#portfolio-panel header button').click();
      await grant();
      await writeFile(boardFile, JSON.stringify(publication(projectId)), { mode: 0o600 });
      await open();
      await page.getByText('复盘 · 资料覆盖 3 / 4').waitFor();
      await page.getByLabel('基金代码', { exact: true }).fill('510001');
      await page.getByLabel('份额类别', { exact: true }).fill('A');
      await page.getByText('加入自选', { exact: true }).click();
      await page.getByText(/510001 A/).waitFor();
      await page.getByRole('button', { name: '准备公开研究问题' }).click();
      assert.match(await page.locator('#question').inputValue(), /公开基金.*510001/);
      assert.equal(f.modelCalls(), 0);
      await page.locator('#question').fill('');
      await open();
      await page.getByRole('button', { name: '查看已确认持仓' }).click();
      await page.locator('#private-holdings').waitFor();
      assert.match(await page.locator('#private-holdings').innerText(), /synthetic-a/);
      await page.locator('#private-holdings header button').click();
      await page.reload();
      await open();
      await page.getByText('复盘 · 资料覆盖 3 / 4').waitFor();
      await page.locator('#portfolio-panel summary').first().click();
      await page.getByText(/hard-v1/).waitFor();
      if (process.env.DESK_SCREENSHOTS)
        await page.screenshot({
          path: join(process.env.DESK_SCREENSHOTS, 'board-' + width + '.png')
        });
      await page.getByLabel('复盘日期').selectOption('board-1');
      await page.getByText('无变化 · 4').waitFor();
      await page.getByText('移除自选', { exact: true }).click();
      await page.getByText('研究范围 · 0').waitFor();
      await page.locator('#portfolio-panel header button').click();
      await page.reload();
      await page.locator('#portfolio-link').waitFor({ state: 'attached' });
      await page.locator('#question').fill('全部账户 2030-01-31 持仓');
      await page.locator('#send').click();
      await page.locator('#private-holdings').waitFor();
      assert.match(await page.locator('#private-holdings').innerText(), /synthetic-a/);
      if (process.env.DESK_SCREENSHOTS)
        await page.screenshot({
          path: join(process.env.DESK_SCREENSHOTS, 'query-' + width + '.png')
        });
      await page.locator('#private-holdings button').click();
      assert.deepEqual(failures, []);
      await ctx.close();
    }
    assert.equal(f.modelCalls(), 0);
  }
);

async function householdGrant(f, projectId) {
  const file = join(f.root, 'household-' + projectId + '.json');
  const grant = {
    owner: accountProjectBasename(subjects[0]),
    projectId,
    householdId: '425f7d55-1f71-41c8-a8b1-57aeadc3db63',
    expiresAt: Date.now() + 172800000,
    operations: ['read', 'confirm'],
    revoked: []
  };
  const save = () => writeFile(file, JSON.stringify(grant), { mode: 0o600 });
  await save();
  return { file, grant, save };
}

test(
  'household authorization, concurrent confirmation, cold corrections, monthly handling and revoked comparisons',
  { skip: !postgres, timeout: 60000 },
  async (t) => {
    const f = await fixture(t),
      [a, b] = subjects;
    const { projectId, usageScope } = (await f.read('/api/workspace')).body;
    const { sample } = await import('../fixtures/household/demo.mjs');
    const { household } = await import('../src/household/workspace.mts');
    const host = { projectDir: f.projectDir(a), projectId, connectionString: postgres };
    const call = (body, subject = a) =>
      f.request('/api/owner/household', {
        subject,
        method: 'POST',
        headers: { [scopeHeader]: usageScope },
        body
      });
    const ok = async (body) => {
      const r = await call(body);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.match(r.headers['cache-control'], /no-store/);
      return r.body;
    };
    const open = { action: 'open' };
    const { retirementProgressExample } =
      await import('../src/gui/retirement-progress-example.mts');
    const { reviewRetirementProgress } =
      await import('../src/finance/planning/retirement-progress-review.mts');
    const preview = { action: 'retirement-progress-preview', input: retirementProgressExample() };
    assert.equal((await call(preview, null)).status, 401);
    assert.equal((await call(preview, b)).status, 412);
    assert.equal((await call(preview)).status, 403);
    assert.equal((await call(open, null)).status, 401);
    assert.equal((await call(open, b)).status, 412);
    assert.equal((await call(open)).status, 403);
    const { file, grant, save } = await householdGrant(f, projectId);
    for (const body of [
      { ...open, householdId: grant.householdId },
      { action: 'model' },
      { action: 'export' },
      { ...open, path: '/tmp' }
    ])
      assert.equal((await call(body)).status, 403);
    await assert.rejects(household({ ...host, projectDir: f.projectDir(b) }, open));
    const policyId = 'dae66c70-5987-4d3b-9baf-9b7c245cf601';
    const policy = {
      action: 'policy-save',
      id: policyId,
      previous: null,
      input: {
        type: '医疗险',
        insured: '家人 A',
        currency: 'CNY',
        premiumCents: 120000,
        frequency: 'annual',
        coverFrom: '2025-06-01',
        coverThrough: null,
        payFrom: '2025-08-01',
        payThrough: '2030-08-01',
        renewalReview: null
      }
    };
    const denied = await call(policy, b);
    assert.notEqual(denied.status, 200);
    const createdPolicy = await ok(policy);
    assert.equal(
      (await call({ ...policy, input: { ...policy.input, premiumCents: 145000 } })).status,
      409
    );
    assert.deepEqual(
      (await ok({ action: 'policies', asOf: '2026-12-01' })).policies.map((p) => [
        p.id,
        p.nextPremium
      ]),
      [[policyId, '2027-08-01']]
    );
    grant.operations = ['read'];
    await save();
    {
      const { digest: householdScopeDigest } = await import('../src/portfolio-ledger/model.mts');
      const scope = householdScopeDigest([
        'household@1',
        grant.owner,
        projectId,
        grant.householdId
      ]);
      const countEvents = () =>
        withPostgresRuntimeScope(postgres, { scope, readOnly: true }, async (tx) => {
          const { rows } = await tx.query(
            'SELECT count(*) AS count FROM open_etf_runtime.household_events'
          );
          return rows[0].count;
        });
      const before = await ok(open);
      const eventCount = await countEvents();
      const answer = await ok(preview);
      assert.equal(answer.persisted, false);
      assert.deepEqual(answer.progress, reviewRetirementProgress(preview.input));
      assert.deepEqual(await ok(preview), answer);
      assert.equal((await call({ ...preview, version: '0'.repeat(64) })).status, 403);
      assert.equal((await call({ ...preview, input: { schemaVersion: 'wrong' } })).status, 400);
      assert.equal((await call({ ...preview, input: { data: 'x'.repeat(16001) } })).status, 400);
      assert.deepEqual(await ok(open), before);
      assert.equal(await countEvents(), eventCount);
    }
    assert.equal((await call({ ...policy, previous: createdPolicy.revision })).status, 403);
    assert.equal(
      (
        await call({
          action: 'policy-archive',
          id: policyId,
          previous: createdPolicy.revision,
          confirm: true
        })
      ).status,
      403
    );
    assert.equal((await ok({ action: 'policies' })).policies.length, 1);
    grant.operations = ['read', 'confirm'];
    grant.revoked = [createdPolicy.revision];
    await save();
    assert.deepEqual((await ok({ action: 'policies' })).policies, []);
    assert.equal((await call({ ...policy, previous: createdPolicy.revision })).status, 410);
    grant.revoked = [];
    await save();
    const prepare = (parent, input) => ok({ action: 'prepare', parent, input });
    const invalid = sample();
    invalid.payments[0].basis = 'scenario';
    assert.equal((await call({ action: 'prepare', parent: null, input: invalid })).status, 403);
    const first = await prepare(null, sample());
    const restored = await household(host, open);
    assert.equal(restored.pending[0].draft, first.draft);
    const review = { action: 'review', draft: first.draft };
    await assert.rejects(household(host, review, () => first.expires + 1));
    const r = await ok(review);
    const cmd = { action: 'confirm', draft: first.draft, confirm: true, preview: r.preview };
    assert.equal((await call({ ...cmd, preview: '0'.repeat(64) })).status, 409);
    const receipts = await Promise.all([ok(cmd), ok(cmd)]);
    assert.equal(receipts.filter((v) => !v.duplicate).length, 1);
    const original = r.preview;
    assert.equal((await ok(open)).versions.length, 1);
    await ok({ action: 'baseline', version: original, confirm: true });
    const next = await prepare(original, sample(true));
    const stale = await prepare(original, sample());
    const checked = await ok({ action: 'review', draft: next.draft });
    const { version } = await ok({ ...cmd, draft: next.draft, preview: checked.preview });
    assert.equal((await call({ action: 'review', draft: stale.draft })).status, 409);
    const cold = await household(host, open);
    assert.equal(cold.head, version);
    assert.equal(cold.baseline, original);
    assert.equal(cold.versions.length, 2);
    {
      const { digest: scopeDigest } = await import('../src/portfolio-ledger/model.mts');
      const scope = scopeDigest(['household@1', grant.owner, projectId, grant.householdId]);
      const count = () =>
        withPostgresRuntimeScope(postgres, { scope, readOnly: true }, async (tx) => {
          const { rows } = await tx.query(
            'SELECT count(*) AS count FROM open_etf_runtime.household_events'
          );
          return Number(rows[0].count);
        });
      const eventCount = await count();
      const input = retirementProgressExample();
      input.attribution.coverage.valuation = null;
      input.cashBudget = null;
      const trial = await ok({ action: 'retirement-progress-preview', input });
      const cmd = {
        action: 'retirement-progress-confirm',
        input,
        preview: trial.previewSha256,
        confirm: true
      };
      assert.equal((await call(cmd, null)).status, 401);
      assert.equal((await call(cmd, b)).status, 412);
      grant.operations = ['read'];
      await save();
      assert.equal((await call(cmd)).status, 403);
      grant.operations = ['read', 'confirm'];
      await save();
      assert.equal((await call({ ...cmd, preview: '0'.repeat(64) })).status, 409);
      assert.equal(await count(), eventCount);
      const receipts = await Promise.all([ok(cmd), ok(cmd)]);
      assert.equal(receipts.filter((r) => !r.duplicate).length, 1);
      const originalRecord = receipts[0].record;
      assert.deepEqual(receipts[1].record, originalRecord);
      assert.equal(await count(), eventCount + 1);
      const revised = await ok(preview);
      const latest = (await ok({ ...cmd, input: preview.input, preview: revised.previewSha256 }))
        .record;
      assert.notEqual(latest.version, originalRecord.version);
      assert.equal(await count(), eventCount + 2);
      assert.deepEqual(await ok(open), cold);
      const read = { action: 'retirement-progress-read', version: originalRecord.version };
      const restored = await household(host, read);
      assert.deepEqual(restored.record, originalRecord);
      assert.equal(restored.record.progress.attribution.components.valuation, null);
      assert.deepEqual(
        (await ok({ action: 'retirement-progress-read', version: latest.version })).record,
        latest
      );
      assert.equal((await call(read, b)).status, 412);
      grant.operations = ['read'];
      await save();
      assert.deepEqual((await ok(read)).record, originalRecord);
      assert.deepEqual(
        (await ok({ action: 'retirement-progress-history' })).versions.map((r) => r.version),
        [originalRecord.version, latest.version]
      );
      assert.equal((await call(cmd)).status, 403);
      grant.operations = ['read', 'confirm'];
      grant.revoked = [originalRecord.version];
      await save();
      assert.equal((await call(read)).status, 410);
      assert.equal((await call(cmd)).status, 410);
      assert.deepEqual(
        (await ok({ action: 'retirement-progress-history' })).versions.map((r) => r.version),
        [latest.version]
      );
      assert.equal(await count(), eventCount + 2);
      grant.revoked = [];
      const expiresAt = grant.expiresAt;
      grant.expiresAt = Date.now() - 1;
      await save();
      assert.equal((await call(read)).status, 403);
      assert.equal((await call(cmd)).status, 403);
      assert.equal((await call({ action: 'retirement-progress-history' })).status, 403);
      assert.equal(await count(), eventCount + 2);
      grant.expiresAt = expiresAt;
      await save();
    }
    const m = { action: 'monthly', month: '2026-03', version };
    const d = (await ok(m)).detail;
    assert.deepEqual(
      [d.income, d.internalTransfers, d.principal, d.interest, d.knownSavingCents],
      [2100000, 300000, 200000, 100000, 1500000]
    );
    const actualPeriod = await ok({
      action: 'cashflow-period',
      from: '2026-03',
      through: '2026-03'
    });
    assert.equal(actualPeriod.income, d.income);
    assert.equal(actualPeriod.savingRate, 1500000 / 2100000);
    assert.equal(d.preferenceDifferenceCents, -500000);
    assert.equal((await ok({ ...m, month: '2026-02' })).detail.savingRate, null);
    for (const handled of [true, true, false]) await ok({ ...m, action: 'resolve', handled });
    assert.deepEqual(await ok(m), { detail: d, version, history: [true, false] });
    const compare = { action: 'compare', original, current: version, months: [] };
    const plans = await ok(compare);
    assert.equal(plans.mode, 'plans-only');
    assert.equal(plans.actualSavingCents, undefined);
    const actual = await ok({ ...compare, months: ['2026-03'] });
    assert.equal(actual.changes.retirementGapCents, 6000000);
    assert.deepEqual(
      actual.steps.map((s) => s.cents),
      [2000000, null, 3000000, 0, 0]
    );
    assert.equal(actual.unexplainedIncludingInteractionsCents, 1000000);
    assert.equal(actual.objectives[0].expired, true);
    const { digest, inspectPortfolioInput } = await import('../src/portfolio-ledger/model.mts');
    const raw = JSON.parse(await readFile('fixtures/portfolio-ledger/january.json', 'utf8'));
    raw.asOf = '2026-01-31';
    for (const account of raw.accounts) for (const row of account.positions) row.navDate = raw.asOf;
    const { input } = inspectPortfolioInput(raw);
    const versionId = 'portfolio:' + digest(input);
    const projection = join(f.root, 'portfolio-' + projectId + '.json');
    const snapshot = JSON.stringify({
      schemaVersion: 'confirmed-portfolio-read@1',
      projectId,
      expiresAt: Date.now() + 60000,
      versions: [{ input, versionId, revision: 1 }]
    });
    await writeFile(projection, snapshot, { mode: 0o600 });
    const estate = await ok({ action: 'funds-board' });
    assert.ok(estate.assets.some((a) => a.source === 'portfolio'));
    const cashAsset = estate.assets.find((a) => a.source === 'cash');
    assert.ok(cashAsset);
    const setFund = {
      action: 'assign-fund',
      snapshot: estate.snapshot,
      key: cashAsset.key,
      previous: null,
      group: '活钱',
      member: '本人'
    };
    assert.notEqual((await call(setFund, b)).status, 200);
    const changed = await ok(setFund);
    assert.equal((await call(setFund)).status, 409);
    const after = await ok({ action: 'funds-board' });
    assert.equal(after.assets.find((a) => a.key === cashAsset.key).group, '活钱');
    assert.equal(after.assets.find((a) => a.key === cashAsset.key).cents, cashAsset.cents);
    grant.operations = ['read'];
    await save();
    assert.equal(
      (await call({ ...setFund, previous: changed.revision, group: '长期' })).status,
      403
    );
    grant.operations = ['read', 'confirm'];
    await save();
    await ok({ ...setFund, previous: changed.revision, group: '长期' });
    assert.equal(
      (await ok({ action: 'funds-board' })).assets.find((a) => a.key === cashAsset.key).group,
      '长期'
    );
    const request = { action: 'overview', version, holdings: [versionId, versionId] };
    assert.equal((await ok(request)).knownSecuritiesCents, 220000);
    assert.equal(await readFile(projection, 'utf8'), snapshot);
    await rm(projection);
    assert.equal((await call(request)).status, 403);
    assert.equal((await ok({ ...request, holdings: [] })).coverage, 'manual-only');
    grant.operations = ['read'];
    grant.revoked = [original];
    await save();
    assert.equal((await call(compare)).status, 410);
    assert.equal((await call({ ...m, action: 'resolve', handled: true })).status, 403);
    assert.doesNotMatch(JSON.stringify(await ok(open)), new RegExp(original));
    await rm(file);
    await assert.rejects(household(host, open));
    assert.equal((await call(open)).status, 403);
    assert.equal(f.modelCalls(), 0);
  }
);

test(
  'household browser resumes a private snapshot after closing, confirms and reads a month',
  { skip: !postgres || !playwright, timeout: 60000 },
  async (t) => {
    const f = await fixture(t);
    const { projectId } = (await f.read('/api/workspace')).body;
    await householdGrant(f, projectId);
    const { sample } = await import('../fixtures/household/demo.mjs');
    const { chromium } = await import(playwright);
    const browser = await chromium.launch({
      executablePath: process.env.GUI_PDF_CHROMIUM || '/usr/bin/chromium',
      headless: true
    });
    t.after(() => browser.close());
    for (const width of [390, 1280]) {
      const ctx = await browser.newContext({
        viewport: { width, height: 760 },
        isMobile: width === 390,
        serviceWorkers: 'block'
      });
      await ctx.addCookies([
        {
          name: '__Secure-open-etf-account.session_token',
          value: subjects[0],
          url: origin,
          secure: true,
          httpOnly: true
        }
      ]);
      const page = await ctx.newPage();
      page.setDefaultTimeout(5000);
      const failures = [];
      page.on('pageerror', (e) => failures.push(e.message));
      await page.route('**/*', async (route) => {
        const req = route.request(),
          url = new URL(req.url());
        if (url.origin !== origin) {
          failures.push(url.origin);
          return route.abort();
        }
        const h = await req.allHeaders(),
          headers = { Cookie: h.cookie };
        if (h[scopeHeader]) headers[scopeHeader] = h[scopeHeader];
        if (
          req.method() === 'POST' &&
          !['/api/owner/household', '/api/owner/portfolio/query'].includes(url.pathname)
        )
          failures.push(url.pathname);
        const res = await f.request(url.pathname + url.search, {
          method: req.method(),
          headers,
          body: req.postData() ? req.postDataJSON() : undefined
        });
        return route.fulfill({ status: res.status, headers: res.headers, body: res.raw });
      });

      const open = async () => {
        const link = page.locator('#household-link');
        await link.waitFor({ state: 'attached' });
        await page.locator('#office-wealth-toggle').click();
        await link.click();
        await page.getByText(/已确认版本 ·/).waitFor();
      };
      await page.goto(origin + '/');
      await open();
      const retirement = page.getByText('养老目标复盘（手填试算）', { exact: true });
      await retirement.click();
      await page.getByRole('button', { name: '载入合成示例', exact: true }).click();
      await page.getByRole('button', { name: '复算养老目标', exact: true }).click();
      await page.getByText('恢复原计划：每月总存 3333.34 元', { exact: true }).waitFor();
      await page.getByText('达到养老需求：每月总存 5555.56 元', { exact: true }).waitFor();
      await page
        .getByText('达到养老需求现金底线：2027-02-28 首次不足 1555.56 元', { exact: true })
        .waitFor();
      await page.getByText('试算完成，未保存、不入账。', { exact: true }).waitFor();
      await page.getByRole('button', { name: '取消并清空', exact: true }).click();
      await retirement.click();
      assert.equal(await page.getByLabel('养老目标复盘 JSON').inputValue(), '');
      assert.equal(
        await page.getByText('恢复原计划：每月总存 3333.34 元', { exact: true }).count(),
        0
      );
      await page.getByRole('button', { name: '载入合成示例', exact: true }).click();
      await page.getByRole('button', { name: '复算养老目标', exact: true }).click();
      await page.getByText('试算完成，未保存、不入账。', { exact: true }).waitFor();
      await page.getByRole('button', { name: '确认保存本次试算', exact: true }).click();
      await page.getByText(/已保存试算快照：/).waitFor();
      await page.getByRole('button', { name: '取消并清空', exact: true }).click();
      await retirement.click();
      await page.getByRole('button', { name: '读取已保存试算历史', exact: true }).click();
      await page.getByRole('button', { name: /^retirement · 2027-01-31 ·/ }).click();
      await page.getByText(/原保存快照（未重新计算）：/).waitFor();
      await page.getByText('恢复原计划：每月总存 3333.34 元', { exact: true }).waitFor();
      await page.getByRole('button', { name: '取消并清空', exact: true }).click();
      if (width === 390) {
        await page.getByRole('form', { name: '记录月度收支' }).waitFor();
        assert.equal(await page.getByLabel('账本快照 JSON').isVisible(), false);
        if (process.env.DESK_SCREENSHOTS)
          await page
            .locator('#household-panel')
            .screenshot({ path: join(process.env.DESK_SCREENSHOTS, 'household-form-390.png') });
        await page.locator('[name=month]').fill('2026-03');
        await page.locator('[name=income]').fill('12000');
        await page.locator('[name=expense]').fill('7000');
        await page.locator('[name=interest]').fill('500');
        await page.locator('[name=principal]').fill('1000');
        await page.locator('[name=cash]').fill('0');
        await page.getByText('保存草稿并核对', { exact: true }).click();
      } else {
        await page.getByText('高级：导入或编辑完整快照（JSON）', { exact: true }).click();
        await page.getByLabel('账本快照 JSON').fill(JSON.stringify(sample(true)));
        await page.getByText('预检并保存草稿', { exact: true }).click();
      }
      await page.getByText('草稿已保存').waitFor();
      await page.reload();
      await open();
      await page.getByText('继续复核 2026-03-31').click();
      if (width === 390) {
        await page.getByText(/收入 12,000.00 元/).waitFor();
        await page.getByText(/偿还本金 1,000.00 元/).waitFor();
        if (process.env.DESK_SCREENSHOTS)
          await page
            .locator('#household-panel')
            .screenshot({ path: join(process.env.DESK_SCREENSHOTS, 'household-review-390.png') });
      }
      await page.getByText('确认入账', { exact: true }).click();
      await page.getByText('已确认版本 · ' + (width === 390 ? 1 : 2)).waitFor();
      await page.getByText('查看收支', { exact: true }).click();
      await page
        .locator('#household-panel .wealth-result')
        .getByText(/已知储蓄/)
        .waitFor();
      assert.match(await page.locator('#household-panel pre').textContent(), /knownSavingCents/);
      if (width === 390) {
        await page
          .locator('#household-panel .wealth-result')
          .getByText(/已知储蓄 4,500.00 元/)
          .waitFor();
        await page
          .locator('#household-panel .wealth-result')
          .getByText(/已知还本后结余 3,500.00 元/)
          .waitFor();
        await page.getByText('三笔钱管理', { exact: true }).click();
        await page.getByText('账外现金 · 0.00 元', { exact: true }).click();
        await page.getByLabel('资金用途 账外现金').selectOption('活钱');
        await page.getByLabel('归属代号 账外现金').selectOption('家人 B');
        await page.getByRole('button', { name: '保存归类', exact: true }).click();
        await page.getByText('已保存归类，未改资产金额。', { exact: true }).waitFor();
        await page.getByLabel('家庭成员筛选', { exact: true }).selectOption('本人');
        assert.equal(await page.getByLabel('资金用途 账外现金').count(), 0);
        await page.getByLabel('家庭成员筛选', { exact: true }).selectOption('家人 B');
        assert.equal(await page.getByLabel('资金用途 账外现金').inputValue(), '活钱');
        if (process.env.DESK_SCREENSHOTS) {
          await page.locator('#household-panel').evaluate((e) => (e.scrollTop = 0));
          await page
            .locator('#household-panel')
            .screenshot({ path: join(process.env.DESK_SCREENSHOTS, 'three-funds-mobile.png') });
        }
        await page.reload();
        await open();
        await page.getByText('三笔钱管理', { exact: true }).click();
        await page.getByText('账外现金 · 0.00 元', { exact: true }).click();
        await page.getByLabel('资金用途 账外现金').selectOption('稳健');
        await page.getByRole('button', { name: '保存归类', exact: true }).click();
        await page.getByText('已保存归类，未改资产金额。', { exact: true }).waitFor();
        await page.getByText('三笔钱管理', { exact: true }).click();
        await page.getByText('现金流盘点与储蓄率', { exact: true }).click();
        await page.getByRole('button', { name: '查看盘点' }).click();
        await page.getByText('已记录收支的储蓄率：37.5%', { exact: true }).waitFor();
        await page.getByText('我的保单', { exact: true }).click();
        await page.getByRole('button', { name: '新增保单' }).click();
        await page.getByLabel('险种', { exact: true }).selectOption('重疾险');
        await page.getByLabel('被保人代号').selectOption('家人 B');
        await page.getByLabel('每期保费').fill('1200');
        await page.getByLabel('首次缴费日').fill('2025-04-08');
        await page.getByLabel('缴费截止日').fill('2030-04-08');
        await page.getByLabel('保障开始日').fill('2025-04-08');
        await page.getByRole('button', { name: '保存保单' }).click();
        await page.getByText('保单已保存。').waitFor();
        if (process.env.DESK_SCREENSHOTS)
          await page
            .locator('#household-panel')
            .screenshot({ path: join(process.env.DESK_SCREENSHOTS, 'family-finance-mobile.png') });
        await page.reload();
        await open();
        await page.getByText('我的保单', { exact: true }).click();
        await page.getByText('重疾险 · 家人 B', { exact: true }).waitFor();
        await page.getByRole('button', { name: '编辑', exact: true }).click();
        await page.getByLabel('每期保费').fill('1300');
        await page.getByRole('button', { name: '保存保单' }).click();
        await page.getByText(/年缴 1,300.00 元/).waitFor();
        await page.getByText('保障矩阵 · 在册保单', { exact: true }).waitFor();
        await page.getByLabel('家庭成员（保单筛选）', { exact: true }).selectOption('家人 B');
        await page.getByText(/重疾险 1 份.*合同保费/).waitFor();
        await page.getByRole('button', { name: '分享全家脱敏摘要' }).click();
        const aggregate = await page.getByRole('textbox', { name: '脱敏分享预览' }).inputValue();
        assert.match(aggregate, /重疾险 1 份/);
        assert.doesNotMatch(aggregate, /家人 B|1300|2025|2030/);
        await page.getByRole('button', { name: '返回保单' }).click();
        await page.getByRole('button', { name: '分享脱敏摘要' }).click();
        const shared = await page.getByRole('textbox', { name: '脱敏分享预览' }).inputValue();
        assert.match(shared, /重疾险 · 年缴/);
        assert.doesNotMatch(shared, /家人 B|1,300|1300|2025|2030/);
        await page.getByRole('button', { name: '返回保单' }).click();
        await page.getByRole('button', { name: '归档', exact: true }).click();
        await page.getByRole('button', { name: '确认归档' }).click();
        await page.getByText('已归档。', { exact: true }).waitFor();
        await page.getByText('已归档（1）', { exact: true }).click();
        await page.getByText('重疾险 · 家人 B', { exact: true }).waitFor();
        const { digest, inspectPortfolioInput } = await import('../src/portfolio-ledger/model.mts');
        const raw = JSON.parse(await readFile('fixtures/portfolio-ledger/january.json', 'utf8'));
        raw.asOf = '2026-01-31';
        for (const account of raw.accounts)
          for (const row of account.positions) row.navDate = raw.asOf;
        const { input } = inspectPortfolioInput(raw);
        await writeFile(
          join(f.root, 'portfolio-' + projectId + '.json'),
          JSON.stringify({
            schemaVersion: 'confirmed-portfolio-read@1',
            projectId,
            expiresAt: Date.now() + 300000,
            versions: [{ input, versionId: 'portfolio:' + digest(input), revision: 1 }]
          }),
          { mode: 0o600 }
        );
        await page.getByRole('button', { name: '选择已确认持仓' }).click();
        await page.getByText(/已选 2026-01-31 持仓/).waitFor();
        await page.getByText('查看总览', { exact: true }).click();
        await page.getByText(/证券市值 2,200.00 元.*净资产 待核对/).waitFor();
        await page.getByText(/已记录现金 0.00 元.*已记录负债 待核对/).waitFor();
        if (process.env.DESK_SCREENSHOTS)
          await page
            .locator('#household-panel')
            .screenshot({ path: join(process.env.DESK_SCREENSHOTS, 'household-holdings-390.png') });
        await page.getByText('查看收支', { exact: true }).click();
        await page
          .locator('#household-panel .wealth-result')
          .getByText(/已知储蓄 4,500.00 元/)
          .waitFor();
      }
      if (process.env.DESK_SCREENSHOTS)
        await page.screenshot({
          path: join(process.env.DESK_SCREENSHOTS, 'household-' + width + '.png')
        });
      await page.locator('#household-panel header button').click();
      assert.deepEqual(failures, []);
      await ctx.close();
    }
    assert.equal(f.modelCalls(), 0);
  }
);

test(
  'account management keeps daily watches scoped without a separate schedule host',
  { skip: !postgres },
  async (t) => {
    const f = await fixture(t);
    const path = '/api/schedule-management';
    assert.ok((await f.read('/api/workspace')).body.capabilities.includes('schedule-management'));
    assert.notEqual((await f.read(path, null)).status, 200);
    const created = await f.request('/api/daily-watch', {
      subject: subjects[0],
      method: 'POST',
      body: { question: '合成追踪', localTime: '09:30', enabled: false }
    });
    assert.ok(created.status < 300, String(created.status));
    const a = await f.read(path);
    assert.equal(a.status, 200);
    assert.equal(a.body.items[0].state, 'paused');
    assert.equal(a.body.items[0].localTime, '09:30');
    assert.deepEqual((await f.read(path, subjects[1])).body.items, []);
    assert.equal(f.modelCalls(), 0);
  }
);
test(
  'account memory uses the pinned workspace, rejects stale tabs and erases revisions',
  { skip: !postgres },
  async (t) => {
    const f = await fixture(t);
    const a = (await f.read('/api/workspace')).body;
    if (!a.capabilities.includes('owner-memory')) {
      assert.equal((await f.read('/api/owner/memories')).status, 404);
      if (process.env.OPEN_ETF_TEST_ACCOUNT_MEMORY) assert.fail('missing account memory');
      return;
    }
    const b = (await f.read('/api/workspace', subjects[1])).body;
    const path = '/api/owner/memories';
    const call = (
      method,
      suffix = '',
      body,
      subject = subjects[0],
      scope = a.usageScope,
      headers = {}
    ) =>
      f.request(path + suffix, {
        subject,
        method,
        body,
        headers: { [scopeHeader]: scope, ...headers }
      });
    assert.equal((await f.read(path)).status, 412);
    assert.equal((await call('GET', '', undefined, null)).status, 401);
    assert.equal((await call('POST', '', { body: 'old tab' }, subjects[1])).status, 412);
    const created = await call('POST', '', { body: '合成记忆' });
    assert.equal(created.status, 201);
    const key = '/' + created.body.id;
    assert.equal((await call('GET', key, undefined, subjects[1], b.usageScope)).status, 404);
    assert.equal(
      (await call('DELETE', key, { version: 1 }, subjects[1], b.usageScope)).status,
      409
    );
    assert.equal(
      (
        await call('PATCH', key, { version: 1, enabled: false }, subjects[0], a.usageScope, {
          Origin: 'https://other.example'
        })
      ).status,
      403
    );
    assert.equal((await call('PATCH', key, { version: 1, enabled: false })).body.enabled, false);
    assert.equal((await call('DELETE', key, { version: 1 })).status, 409);
    assert.equal((await call('GET', key + '/revisions')).body.revisions.length, 2);
    assert.equal((await call('DELETE', key, { version: 2 })).status, 204);
    assert.equal((await call('GET', key + '/revisions')).status, 404);
    const scope = createHash('sha256')
      .update(JSON.stringify(['account-memory@1', a.projectId]))
      .digest('hex');
    await withPostgresRuntimeScope(postgres, { scope, readOnly: true }, async (tx) => {
      const revisions = await tx.query(
        'SELECT body,source FROM owner_memory_revisions WHERE id=$1',
        [created.body.id]
      );
      assert.equal(revisions.rows.length, 3);
      assert.ok(revisions.rows.every((row) => row.body === null && row.source === null));
    });
    assert.deepEqual((await call('GET')).body.memories, []);
    assert.equal(f.modelCalls(), 0);
  }
);

test(
  'account memory survives reload and supports editing, disabling and deleting in Chrome',
  { skip: !postgres || !playwright, timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    if (!(await f.read('/api/workspace')).body.capabilities.includes('owner-memory')) {
      if (process.env.OPEN_ETF_TEST_ACCOUNT_MEMORY) assert.fail('missing account memory');
      const { page } = await ownerBrowser(t, f, subjects[0]);
      await page.goto(origin + '/');
      await page.locator('#office-personal-toggle').click();
      await page.locator('#owner-memory-link').click();
      const dialog = page.getByRole('dialog', { name: '记忆管理' });
      await dialog.getByText(/未提供长期记忆服务/).waitFor();
      assert.equal(await dialog.locator('[data-memory=add]').count(), 0);
      assert.equal(f.modelCalls(), 0);
      return;
    }
    const { page } = await ownerBrowser(t, f, subjects[0]);
    await page.goto(origin + '/');
    const open = async () => {
      await page.locator('#office-personal-toggle').click();
      await page.locator('#owner-memory-link').click();
    };
    const action = (key) => page.locator('[data-memory="' + key + '"]').click();
    const entry = page.locator('#owner-memory-body');
    await open();
    await action('add');
    await entry.fill('合成偏好：先列数据来源');
    await action('save');
    await page.getByText('已新增记忆。').waitFor();
    await page.reload();
    await open();
    await page.getByText('合成偏好：先列数据来源').waitFor();
    await page.getByText('编辑', { exact: true }).click();
    await entry.fill('合成偏好：先列来源，再列日期');
    await page.locator('[data-memory="enabled"]').uncheck();
    await action('save');
    await page.getByText('已更新记忆。').waitFor();
    await page.reload();
    await open();
    await page.getByText('已停用', { exact: true }).waitFor();
    await page.getByText('合成偏好：先列来源，再列日期').waitFor();
    if (process.env.DESK_SCREENSHOTS)
      await page.screenshot({ path: join(process.env.DESK_SCREENSHOTS, 'account-memory.png') });
    page.once('dialog', (d) => d.accept());
    await page.getByText('删除', { exact: true }).click();
    await page.getByText(/已删除记忆/).waitFor();
    await page.reload();
    await open();
    await page.getByText('还没有保存的记忆。').waitFor();
    assert.equal(f.modelCalls(), 0);
  }
);

test(
  'account toolbar opens without history and reloads saved daily watches',
  { skip: !postgres || !playwright, timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    const { page } = await ownerBrowser(t, f, subjects[0]);
    await page.goto(origin + '/');
    assert.equal(await page.locator('#history').isVisible(), false);
    if (!(await f.read('/api/workspace')).body.capabilities.includes('owner-memory')) {
      await page.locator('#office-personal-toggle').click();
      await page.locator('#owner-memory-link').click();
      const dialog = page.getByRole('dialog', { name: '记忆管理' });
      await dialog.getByText(/未提供长期记忆服务/).waitFor();
      await dialog.getByText('搜索会话标题').click();
      assert.ok(
        await page.locator('#history-search').evaluate((el) => document.activeElement === el)
      );
    }
    await page.locator('#office-personal-toggle').click();
    await page.locator('#schedule-management-link').click();
    await page.getByText('还没有定时任务。').waitFor();
    await page.getByText('新建定时任务', { exact: true }).click();
    await page.locator('#daily-question').fill('合成账户追踪');
    await page.locator('#daily-time').fill('12:30');
    await page.locator('#daily-enabled').uncheck();
    await page.locator('#daily-use-original').check();
    await page.locator('#daily-save').click();
    await page.getByRole('heading', { name: '合成账户追踪' }).waitFor();
    await page.reload();
    await page.locator('#office-personal-toggle').click();
    await page.locator('#schedule-management-link').click();
    await page.getByText('已暂停', { exact: true }).waitFor();
    await page.getByText('编辑', { exact: true }).click();
    await page.locator('#daily-question').waitFor();
    assert.equal(await page.locator('#daily-question').inputValue(), '合成账户追踪');
    assert.equal(f.modelCalls(), 0);
  }
);
test(
  'keyboard focus follows a selected history row on desktop and its visible toggle on mobile',
  {
    skip: (!postgres || !playwright) && 'requires disposable PostgreSQL and Chromium/Playwright',
    timeout: 60_000
  },
  async (t) => {
    const f = await fixture(t);
    const first = 'focus-first',
      second = 'focus-second',
      projectDir = f.projectDir(subjects[0]);
    for (const conversationId of [first, second])
      await createConversation({ projectDir, conversationId });
    const { page, writes } = await ownerBrowser(t, f, subjects[0]);
    const selected = (id) =>
      page.locator('#conversation-list button[data-conversation="' + id + '"]');
    const focused = (target) => target.evaluate((el) => document.activeElement === el);
    const toggle = page.locator('#history-toggle'),
      search = page.locator('#history-search');
    for (const width of [1440, 390]) {
      // The first pass leaves this same Page at #focus-second. Navigating only
      // its fragment does not reopen the first conversation on a fresh mobile UI.
      await page.goto('about:blank');
      await page.setViewportSize({ width, height: 800 });
      await page.goto(origin + '/#' + first);
      await page
        .locator('#workspace-entry-state[data-loading="false"]')
        .waitFor({ state: 'attached' });
      await selected(first)
        .and(page.locator('[aria-current="true"]'))
        .waitFor({ state: 'attached' });
      await page.locator('#transcript[aria-busy="false"]').waitFor({ state: 'attached' });
      if (!(await search.isVisible())) await toggle.press('Enter');
      await search.fill(second);
      assert.equal(await focused(search), true, 'search redraw must not steal input focus');
      assert.equal(await selected(first).count(), 0);
      await search.fill('');
      await selected(second).press('Enter');
      await page.waitForFunction(
        (id) =>
          location.hash === '#' + id &&
          document.getElementById('transcript').getAttribute('aria-busy') === 'false',
        second
      );
      if (width === 1440) {
        assert.equal(
          await focused(selected(second)),
          true,
          'redraw must preserve the selected keyboard row'
        );
        assert.equal(await selected(second).getAttribute('aria-current'), 'true');
      } else {
        assert.equal(await search.isVisible(), false);
        assert.equal(
          await focused(toggle),
          true,
          'do not leave focus in a closed drawer or on the body'
        );
        await page.keyboard.press('Enter');
        assert.equal(await search.isVisible(), true, 'the next Enter reopens history');
        assert.equal(await selected(second).getAttribute('aria-current'), 'true');
      }
    }
    assert.deepEqual(writes, []);
    assert.equal(f.modelCalls(), 0);
  }
);

test(
  'retirement workbench binds a transient calculation to only the signed-in workspace',
  { skip: !postgres && 'requires disposable PostgreSQL' },
  async (t) => {
    const f = await fixture(t);
    const { usageScope, capabilities } = (await f.read('/api/workspace')).body;
    assert.ok(capabilities.includes('owner-planning'));
    const call = (body, subject = subjects[0], scope = usageScope) =>
      f.request('/api/owner/planning', {
        subject,
        method: 'POST',
        headers: { [scopeHeader]: scope },
        body
      });
    const plan = {
      principal: '180000',
      monthlySaving: '3000',
      monthlySpending: '8000',
      currentAge: 50,
      stopAge: 60,
      planThroughAge: 70,
      pension: { kind: 'specified', fromAge: 65, monthly: '3000' }
    };
    const baseline = await call(plan);
    assert.equal(baseline.status, 200);
    assert.equal(baseline.body.gap, '24000000');
    assert.match(baseline.headers['cache-control'], /no-store/);
    assert.equal((await call(plan, subjects[1])).status, 412);
    assert.notEqual((await call(plan, null)).status, 200);
    assert.equal((await call({ ...plan, pension: undefined })).status, 400);
    assert.equal((await call({ ...plan, save: true })).status, 400);
    assert.equal((await call({ ...plan, firstYearIncomeLoss: '3001' })).status, 400);
    const variant = await call({ ...plan, firstYearIncomeLoss: '1500' });
    assert.equal(variant.body.comparison.delta, '1800000');
    assert.deepEqual((await call(plan)).body, baseline.body);
    assert.equal(f.modelCalls(), 0);
  }
);
test(
  'retirement workbench compares scenarios on one form and discards private notes',
  { skip: !postgres || !playwright, timeout: 60000 },
  async (t) => {
    const f = await fixture(t);
    const { page, writes, responses } = await ownerBrowser(t, f, subjects[0]);
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(origin + '/');
      const open = async () => {
        await page.locator('#office-life-toggle').click();
        const entry = page.locator('#planning-link');
        await entry.waitFor({ state: 'visible' });
        await entry.click();
      };
      await open();
      const dialog = page.locator('#planning-panel');
      const click = (text) => dialog.getByRole('button', { name: text, exact: true }).click();
      if (process.env.DESK_SCREENSHOTS)
        await page.screenshot({
          path: join(process.env.DESK_SCREENSHOTS, 'start-' + width + '.png')
        });
      await click('计算养老缺口');
      await dialog.getByRole('alert').waitFor();
      await click('用示例算一遍');
      await dialog.getByText('退休时还差 240,000 元').waitFor();
      const result = dialog.locator('.plan-result');
      assert.ok((await result.innerText()).includes('示例方案 · 仅供体验'));
      assert.deepEqual(await result.locator('.plan-stages h4').allTextContents(), [
        '现在 · 50 岁',
        '退休时 · 60 岁',
        '退休后 · 算至 70 岁生日'
      ]);
      assert.match(await result.locator('.plan-hero').innerText(), /每月至少存 5,000 元/);
      assert.match(await result.locator('.plan-stages').innerText(), /预计积累\s*540,000 元/);
      assert.match(await result.locator('.plan-stages').innerText(), /目标养老本金\s*780,000 元/);
      assert.match(await result.locator('.plan-stages').innerText(), /65 岁起每月 3,000 元/);
      assert.equal(await dialog.locator('.plan-options').evaluate((e) => e.open), false);
      assert.equal(await dialog.locator('.plan-method').evaluate((e) => e.open), false);
      assert.ok(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      if (process.env.DESK_SCREENSHOTS)
        await page.screenshot({
          path: join(process.env.DESK_SCREENSHOTS, 'plan-result-' + width + '.png')
        });
      await click('调整方案');
      assert.equal(
        await dialog.locator('.plan-editor-title').evaluate((e) => e === document.activeElement),
        true
      );
      assert.equal(await dialog.getByLabel('已存的养老钱（元）').inputValue(), '180000');
      await click('比较停存一年');
      await dialog.locator('textarea').fill('synthetic-private-note');
      await dialog
        .getByText('每月少存 3,000 元，一年后恢复，退休缺口 276,000 元，增加 36,000 元')
        .waitFor();
      await dialog.getByText('查看前 12 个月的储蓄变化').click();
      await dialog.getByText('第 12 月 3,000 元 → 0 元', { exact: true }).waitFor();
      assert.ok(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      if (process.env.DESK_SCREENSHOTS)
        await page.screenshot({
          path: join(process.env.DESK_SCREENSHOTS, 'plan-' + width + '.png')
        });
      await click('恢复原方案');
      await dialog.getByText('退休时还差 240,000 元').waitFor();
      assert.equal(await dialog.getByText(/一年后恢复，退休缺口/).count(), 0);
      // A transient connection failure must not require closing the dialog
      // (which would discard every input). Only the first example read fails;
      // the retry goes through the real authenticated server and database.
      const exampleReads = [];
      const failFirstExample = async (route) => {
        const request = route.request().postDataJSON();
        if (request?.example === true) {
          exampleReads.push(request);
          if (exampleReads.length === 1) return route.abort('failed');
        }
        // Continue into ownerBrowser’s in-process account host, never the network.
        return route.fallback();
      };
      await page.route('**/api/owner/planning', failFirstExample);
      const exampleHeading = dialog.getByText('为什么不能拿全部资产做养老本金？');
      await exampleHeading.click();
      await dialog.getByText(/暂时无法核对示例/).waitFor();
      assert.equal(await dialog.getByLabel('已存的养老钱（元）').inputValue(), '180000');
      assert.equal(await dialog.locator('textarea').inputValue(), 'synthetic-private-note');
      await click('重新核对示例');
      await dialog.getByText(/1500.00 元/).waitFor();
      assert.equal(await exampleHeading.evaluate((node) => node === document.activeElement), true);
      await exampleHeading.click();
      await exampleHeading.click();
      await dialog.getByText(/1500.00 元/).waitFor();
      assert.deepEqual(exampleReads, [{ example: true }, { example: true }]);
      await page.unroute('**/api/owner/planning', failFirstExample);
      await click('关闭并清空');
      await open();
      assert.equal(await dialog.locator('textarea').inputValue(), '');
      assert.equal(await dialog.getByLabel('已存的养老钱（元）').inputValue(), '');
      await click('关闭并清空');
    }
    assert.ok(writes.length >= 8 && writes.every((path) => path === '/api/owner/planning'));
    assert.doesNotMatch(
      JSON.stringify(responses.map((r) => r.requestBody)),
      /synthetic-private-note/
    );
    assert.equal(f.modelCalls(), 0);
  }
);

test(
  'native Owner Responses proposes Chinese schedule, writes only at confirmation and rejects foreign scope',
  {
    skip: !postgres && 'requires disposable PostgreSQL',
    timeout: 75000
  },
  async (t) => {
    const f = await fixture(t, 2, undefined, true);
    f.allowFixtureModel();
    const owner = subjects[0];
    const call = (path, body, subject = owner, headers = {}) =>
      f.request(path, { subject, method: 'POST', body, headers });
    const workspace = (await f.read('/api/workspace')).body;
    assert.equal((await f.request('/api/workspace', {})).status, 401);
    assert.deepEqual((await f.read('/api/daily-watch')).body.items, []);
    async function turn(question) {
      const created = await call('/api/conversations', {});
      assert.equal(created.status, 201);
      const path = '/api/conversations/' + created.body.id;
      const admitted = await call(path + '/messages', { messageId: 'schedule-1', question });
      assert.equal(admitted.status, 202);
      for (let i = 0; i < 100; i++) {
        const row = (await f.read(path)).body.messages.find((item) => item.id === 'schedule-1');
        if (row && !row.working && ['completed', 'failed'].includes(row.status))
          return { row, path };
        await new Promise((r) => setTimeout(r, 30));
      }
      assert.fail('no original turn receipt');
    }
    const first = await turn([...schedulePrompts.keys()][0]);
    assert.equal(first.row.scheduleProposal?.status, 'draft');
    assert.deepEqual(first.row.actionCards, [
      {
        schemaVersion: 'workspace-action-card@1',
        type: 'schedule-create',
        status: 'awaiting-confirmation',
        object: { type: 'scheduled-task' },
        actionId: first.row.scheduleProposal.requestId
      }
    ]);
    assert.equal(first.row.scheduleProposal.localTime, '09:00');
    assert.equal(first.row.scheduleProposal.question, scheduleQuestion);
    assert.equal(first.row.scheduleProposal.compilation, 'compiled');
    assert.match(first.row.scheduleProposal.compiledPrompt, /每次执行前12小时/);
    assert.match(first.row.scheduleProposal.compiledPrompt, /重点看纳斯达克/);
    assert.deepEqual((await f.read('/api/daily-watch')).body.items, []);
    assert.deepEqual(
      (await f.read(first.path)).body.messages[0].scheduleProposal,
      first.row.scheduleProposal
    );
    assert.notEqual((await f.read(first.path, subjects[1])).status, 200);
    const second = await turn([...schedulePrompts.keys()][1]);
    assert.equal(second.row.scheduleProposal?.kind, 'draft');
    assert.equal(second.row.scheduleProposal?.localTime, '09:00');
    const unclear = await turn([...schedulePrompts.keys()][2]);
    assert.equal(unclear.row.scheduleProposal?.missing, 'time');
    assert.equal(unclear.row.actionCards[0].status, 'proposed');
    const workdays = await turn([...schedulePrompts.keys()][3]);
    assert.equal(workdays.row.scheduleProposal?.missing, 'unsupported-timing');
    const invalid = await turn([...schedulePrompts.keys()][4]);
    assert.equal(invalid.row.scheduleProposal?.compilation, 'unconfirmed');
    assert.equal(invalid.row.scheduleProposal?.compiledPrompt, undefined);
    assert.equal(invalid.row.actionCards[0].status, 'awaiting-confirmation');
    const unsupportedZone = await turn([...schedulePrompts.keys()][5]);
    assert.equal(unsupportedZone.row.scheduleProposal?.missing, 'time-zone');
    assert.equal(unsupportedZone.row.actionCards[0].status, 'proposed');
    assert.equal(unsupportedZone.row.scheduleProposal.compilation, undefined);
    assert.equal(unsupportedZone.row.scheduleProposal.compiledPrompt, undefined);
    const ordinary = await turn('请解释定时任务的历史记录，不要创建任何新任务');
    assert.equal(ordinary.row.scheduleProposal, undefined);
    assert.deepEqual((await f.read('/api/daily-watch')).body.items, []);
    const modelCallsBeforeWrites = f.modelCalls();
    assert.equal(
      modelCallsBeforeWrites,
      13,
      'six native proposal replies (only valid drafts compile), one ordinary reply'
    );
    const proposal = first.row.scheduleProposal;
    const body = {
      requestId: proposal.requestId,
      question: '合成用户核对后的执行提示',
      originalQuestion: '合成用户核对后的原需求',
      localTime: '10:30',
      enabled: true
    };
    const headers = { [scopeHeader]: workspace.usageScope };
    assert.equal((await call('/api/daily-watch', body, subjects[1], headers)).status, 412);
    const saved = await call('/api/daily-watch', body, owner, headers);
    assert.equal(saved.status, 201);
    assert.equal(saved.body.id, proposal.requestId);
    assert.equal(saved.body.originalQuestion, body.originalQuestion);
    assert.equal(saved.body.question, body.question);
    assert.deepEqual((await call('/api/daily-watch', body, owner, headers)).body, saved.body);
    assert.equal((await f.read('/api/daily-watch')).body.items.length, 1);
    assert.deepEqual((await f.read('/api/daily-watch', subjects[1])).body.items, []);
    const readback = (await f.read(first.path)).body.messages[0];
    assert.equal(readback.scheduleProposal.status, 'saved');
    assert.equal(readback.scheduleProposal.localTime, body.localTime);
    assert.equal(readback.scheduleProposal.question, body.originalQuestion);
    assert.equal(readback.scheduleProposal.compiledPrompt, body.question);
    assert.deepEqual(readback.actionCards, [
      {
        schemaVersion: 'workspace-action-card@1',
        type: 'schedule-create',
        status: 'succeeded',
        object: { type: 'scheduled-task', id: proposal.requestId },
        actionId: proposal.requestId,
        receipt: { id: proposal.requestId }
      }
    ]);
    // A later management edit must replace the saved-card view without a new model call.
    const modified = {
      question: '合成重新编辑后的执行提示',
      originalQuestion: '合成重新编辑后的原需求',
      localTime: '11:15',
      enabled: true
    };
    const edit = await call('/api/daily-watch/' + proposal.requestId, modified, owner, headers);
    assert.equal(edit.status, 200, JSON.stringify(edit.body));
    const coldRead = async () => (await f.read(first.path)).body.messages[0];
    const updated = await coldRead();
    assert.equal(updated.scheduleProposal.localTime, modified.localTime);
    assert.equal(updated.scheduleProposal.question, modified.originalQuestion);
    assert.equal(updated.scheduleProposal.compiledPrompt, modified.question);
    const archivePath = '/api/daily-watch/' + proposal.requestId + '/archive';
    if (playwright) {
      const { page, writes } = await ownerBrowser(t, f, owner);
      const transcript = origin + '/#' + first.path.split('/').at(-1);
      await page.goto(transcript);
      const card = page.locator('[aria-label="定时任务提议"]');
      await card.getByText('已保存定时任务').waitFor();
      assert.match(await card.innerText(), /合成重新编辑后的原需求/);
      assert.match(await card.innerText(), /合成重新编辑后的执行提示/);
      assert.match(await card.innerText(), /11:15/);
      await card.getByText('当前状态：已启用（不代表已执行）。').waitFor();
      const viewport = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 800 });
      const pause = await call(
        '/api/daily-watch/' + proposal.requestId,
        { ...modified, enabled: false },
        owner,
        headers
      );
      assert.equal(pause.status, 200);
      await page.reload();
      await card.getByText('当前状态：已暂停，不会按计划启动新的执行。').waitFor();
      const bounds = await card.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 391);
      await card.getByRole('button', { name: '查看定时任务' }).focus();
      assert.equal(
        await card
          .getByRole('button', { name: '查看定时任务' })
          .evaluate((button) => button === document.activeElement),
        true
      );
      if (viewport) await page.setViewportSize(viewport);
      await card.getByRole('button', { name: '查看定时任务' }).click();
      await page.getByRole('heading', { name: modified.originalQuestion }).waitFor();
      page.on('dialog', (dialog) => dialog.accept());
      await page.getByRole('button', { name: '删除', exact: true }).click();
      await page.getByText('还没有定时任务。').waitFor();
      assert.deepEqual(
        writes.filter((path) => path.endsWith('/archive')),
        [archivePath]
      );
      await page.getByRole('button', { name: '返回工作台', exact: true }).click();
      await card.getByText('定时任务已删除').waitFor();
      assert.equal(await card.getAttribute('data-action-tone'), 'neutral');
      assert.equal(await card.getByRole('button', { name: '核对并创建定时任务' }).count(), 0);
      await page.reload();
      await card.getByText('定时任务已删除').waitFor();
    }
    const deleted = await call(archivePath, {}, owner, headers);
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.archived, true);
    const afterArchive = await coldRead();
    assert.equal(afterArchive.scheduleProposal.archived, true);
    assert.equal(afterArchive.scheduleProposal.enabled, false);
    assert.equal(afterArchive.scheduleProposal.question, modified.originalQuestion);
    assert.equal(afterArchive.actionCards[0].disposition, 'archived');
    assert.equal((await f.read('/api/schedule-management')).body.items.length, 0);
    assert.equal(
      (await call('/api/daily-watch/' + proposal.requestId, modified, owner, headers)).status,
      409
    );
    assert.equal((await call('/api/daily-watch', body, owner, headers)).status, 409);
    assert.equal(
      f.modelCalls(),
      modelCallsBeforeWrites,
      'write, edits, archive and readback never call a model'
    );
  }
);

test(
  'account chat schedules a single run from the composer and persists manual memory',
  { skip: !postgres || !playwright, timeout: 35000 },
  async (t) => {
    const f = await fixture(t, 2, undefined, true);
    f.allowFixtureModel();
    const { page, writes } = await ownerBrowser(t, f, subjects[0]);
    await page.goto(origin + '/');
    await page.locator('#question').fill('创建定时任务6pm告诉我 1+1等于多少');
    await page.locator('#send').click();
    await page.getByRole('button', { name: '核对并创建定时任务' }).waitFor();
    const cardText = await page.locator('[aria-label="定时任务提议"]').innerText();
    if (!cardText.includes('已优化的执行提示词')) {
      const path = writes.find((p) => /^\/api\/conversations\/[^/]+\/messages$/.test(p));
      const row = (await f.read(path?.replace(/\/messages$/, ''))).body.messages?.[0];
      console.log(
        'synthetic card fault',
        JSON.stringify({
          status: row?.status,
          code: row?.code,
          error: row?.error,
          phase: row?.phase,
          working: row?.working,
          scheduleProposal: row?.scheduleProposal,
          calls: f.modelCalls()
        })
      );
    }
    assert.match(cardText, /已优化的执行提示词/, 'actual card: ' + cardText);
    await page.getByRole('button', { name: '核对并创建定时任务' }).click();
    await page.getByText('新建单次任务', { exact: true }).waitFor();
    assert.equal(await page.locator('#daily-time').inputValue(), '18:00');
    assert.equal(await page.locator('#daily-question').inputValue(), '1+1等于多少');
    assert.match(await page.locator('#daily-compiled-prompt').inputValue(), /1\+1等于多少/);
    await page.locator('#daily-save').click();
    await page.getByRole('heading', { name: '1+1等于多少' }).waitFor();
    const savedList = (await f.read('/api/daily-watch')).body.items;
    assert.equal(savedList[0].originalQuestion, '1+1等于多少');
    assert.match(savedList[0].question, /执行约束/);
    await page.reload();
    await page.locator('#office-personal-toggle').click();
    await page.locator('#schedule-management-link').click();
    await page.getByRole('heading', { name: '1+1等于多少' }).waitFor();
    page.on('dialog', (d) => d.accept());
    await page.getByText('取消任务', { exact: true }).click();
    await page.getByText('已取消', { exact: true }).waitFor();
    assert.equal(f.modelCalls(), 2);
    if (!(await f.read('/api/workspace')).body.capabilities.includes('owner-memory')) {
      assert.equal((await f.read('/api/owner/memories')).status, 404);
      return;
    }
    await page.locator('#office-personal-toggle').click();
    await page.locator('#owner-memory-link').click();
    await page.locator('[data-memory=add]').click();
    await page.locator('#owner-memory-body').fill('合成账户记忆');
    await page.locator('[data-memory=save]').click();
    await page.getByText('合成账户记忆', { exact: true }).waitFor();
    await page.reload();
    await page.locator('#office-personal-toggle').click();
    await page.locator('#owner-memory-link').click();
    await page.getByText('合成账户记忆', { exact: true }).waitFor();
    await page.locator('#owner-memory-page').getByText('编辑', { exact: true }).click();
    await page.locator('#owner-memory-body').fill('修改后的合成偏好');
    await page.locator('[data-memory=save]').click();
    await page.getByText('修改后的合成偏好', { exact: true }).waitFor();
    await page.locator('#owner-memory-page').getByText('删除', { exact: true }).click();
    await page.getByText(/已删除记忆/).waitFor();
    const { usageScope } = (await f.read('/api/workspace')).body;
    const empty = await f.request('/api/owner/memories', {
      method: 'GET',
      subject: subjects[0],
      headers: { [scopeHeader]: usageScope }
    });
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.memories, []);
    assert.equal(f.modelCalls(), 2);
  }
);

test(
  'manual owner schedule compiler uses one original native Run and no tools, with explicit confirmation',
  { skip: !postgres, timeout: 45000 },
  async (t) => {
    const f = await fixture(t, 2, undefined, true);
    f.allowFixtureModel();
    const [owner, sibling] = subjects;
    const { usageScope, projectId } = (await f.read('/api/workspace')).body;
    const compileId = (question) =>
      'p' +
      createHash('sha256')
        .update(JSON.stringify(['owner-schedule-compiled@1', projectId, question]))
        .digest('hex')
        .slice(0, 32);
    const headers = { [scopeHeader]: usageScope };
    const question = '手动合成定时研究需求',
      requestId = compileId(question);
    const request = { requestId, question };
    const url = '/api/daily-watch/compile';
    assert.equal((await f.request(url, { method: 'POST', body: request })).status, 401);
    assert.equal(
      (await f.request(url, { method: 'POST', subject: sibling, headers, body: request })).status,
      412
    );
    assert.equal(
      (await f.request(url, { method: 'POST', subject: owner, body: request })).status,
      412
    );
    assert.equal(
      (
        await f.request(url, {
          method: 'POST',
          subject: owner,
          headers,
          body: { ...request, recipient: 'invalid@example.invalid' }
        })
      ).status,
      400
    );
    const { submitResearchTask } = await import('../src/research-project/project.mts');
    await assert.rejects(
      submitResearchTask({
        projectDir: f.projectDir(owner),
        runId: 'invalid-manual-tool-scope',
        question,
        sourceManifestSha256: null,
        enableOwnerScheduleCompile: true,
        authorization: {
          providerApproved: true,
          dataApproved: true,
          costApproved: true,
          ownerData: 'fundlix-owner-sources@1'
        }
      }),
      { code: 'PROJECT_OWNER_SCHEDULE_COMPILE_INVALID' }
    );
    assert.equal(f.modelCalls(), 0);
    const admitted = await f.request(url, {
      method: 'POST',
      subject: owner,
      headers,
      body: request
    });
    assert.equal(admitted.status, 202, JSON.stringify(admitted.body));
    async function settled(id) {
      for (let i = 0; i < 80; i++) {
        const r = await f.request(url + '/' + id, { method: 'GET', subject: owner, headers });
        assert.equal(r.status, 200);
        if (r.body.status !== 'pending') return r.body;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.fail('original manual compile receipt not terminal');
    }
    const good = await settled(requestId);
    assert.equal(good.status, 'compiled', JSON.stringify(good));
    assert.match(good.compiledPrompt, /合成手动原需求/);
    const { inspectResearchTask } = await import('../src/research-project/project.mts');
    const { definition, run } = await inspectResearchTask({
      projectDir: f.projectDir(owner),
      runId: good.runId
    });
    assert.equal(definition.question, question);
    assert.equal(definition.ownerScheduleCompile, 'owner-schedule-compiled@1');
    assert.equal(run.rootUsage.model, 1);
    assert.equal(run.rootUsage.tool, 0);
    assert.equal(run.snapshot.rounds, 1);
    assert.deepEqual(
      (await f.request(url, { method: 'POST', subject: owner, headers, body: request })).body,
      good
    );
    assert.equal(
      (
        await f.request(url, {
          method: 'POST',
          subject: owner,
          headers,
          body: { ...request, question: '修改不同原需求' }
        })
      ).status,
      409
    );
    assert.equal(
      (await f.request(url + '/' + requestId, { method: 'GET', subject: sibling, headers })).status,
      412
    );
    assert.deepEqual((await f.read('/api/daily-watch')).body.items, []);
    assert.equal(f.modelCalls(), 1);
    const bad = compileId('合成编译失败');
    assert.equal(
      (
        await f.request(url, {
          method: 'POST',
          subject: owner,
          headers,
          body: { requestId: bad, question: '合成编译失败' }
        })
      ).status,
      202
    );
    const failed = await settled(bad);
    assert.equal(failed.status, 'unconfirmed');
    assert.equal(failed.compiledPrompt, undefined);
    assert.equal(f.modelCalls(), 2);
    assert.deepEqual((await f.read('/api/daily-watch')).body.items, []);
  }
);

test(
  'manual schedule editor optimizes once, preserves both reviewed texts and reopens cold',
  { skip: !postgres || !playwright, timeout: 45000 },
  async (t) => {
    const f = await fixture(t, 2, undefined, true);
    f.allowFixtureModel();
    const { page, writes } = await ownerBrowser(t, f, subjects[0]);
    await page.goto(origin + '/');
    await page.locator('#office-personal-toggle').click();
    await page.locator('#schedule-management-link').click();
    await page.getByRole('button', { name: '新建定时任务' }).click();
    await page.locator('#daily-question').fill('手动合成定时研究需求');
    await page.locator('#daily-time').fill('09:00');
    await page.locator('#daily-optimize').click();
    await page.locator('#daily-compile-status').filter({ hasText: '已优化执行提示词' }).waitFor();
    const compiled = await page.locator('#daily-compiled-prompt').inputValue();
    assert.match(compiled, /合成手动原需求/);
    assert.deepEqual((await f.read('/api/daily-watch')).body.items, []);
    await page.locator('#daily-optimize').click();
    await page.locator('#daily-compile-status').filter({ hasText: '已优化执行提示词' }).waitFor();
    assert.equal(writes.filter((p) => p === '/api/daily-watch/compile').length, 1);
    assert.equal(f.modelCalls(), 1);
    await page.locator('#daily-save').click();
    await page.getByRole('heading', { name: '手动合成定时研究需求' }).waitFor();
    const [saved] = (await f.read('/api/daily-watch')).body.items;
    assert.equal(saved.originalQuestion, '手动合成定时研究需求');
    assert.equal(saved.question, compiled);
    await page.reload();
    await page.locator('#office-personal-toggle').click();
    await page.locator('#schedule-management-link').click();
    await page.getByRole('heading', { name: '手动合成定时研究需求' }).waitFor();
    await page.getByRole('button', { name: '编辑' }).click();
    await page.locator('#daily-save:not(:disabled)').waitFor();
    assert.equal(await page.locator('#daily-question').inputValue(), '手动合成定时研究需求');
    assert.equal(await page.locator('#daily-compiled-prompt').inputValue(), compiled);
    await page.locator('#daily-question').fill('修改后的合成任务');
    assert.equal(await page.locator('#daily-compiled-prompt').inputValue(), '');
    await page.locator('#daily-optimize').click();
    await page.locator('#daily-compile-status').filter({ hasText: '已优化执行提示词' }).waitFor();
    await page.locator('#daily-save').click();
    await page.getByRole('heading', { name: '修改后的合成任务' }).waitFor();
    const [modified] = (await f.read('/api/daily-watch')).body.items;
    assert.equal(modified.id, saved.id);
    assert.equal(modified.originalQuestion, '修改后的合成任务');
    assert.equal(f.modelCalls(), 2);
  }
);

test(
  'a late manual compiler response cannot overwrite a changed requirement or implicitly save',
  { skip: !postgres || !playwright, timeout: 45000 },
  async (t) => {
    let release, entered;
    const waiting = new Promise((resolve) => {
      entered = resolve;
    });
    const pause = new Promise((resolve) => {
      release = resolve;
    });
    t.after(() => release());
    const f = await fixture(t, 2, undefined, true, async () => {
      entered();
      await pause;
    });
    f.allowFixtureModel();
    const owner = subjects[0];
    const { projectId, usageScope } = (await f.read('/api/workspace')).body;
    const { page, writes } = await ownerBrowser(t, f, owner);
    await page.goto(origin + '/');
    await page.locator('#office-personal-toggle').click();
    await page.locator('#schedule-management-link').click();
    await page.getByRole('button', { name: '新建定时任务' }).click();
    const original = '延迟合成原需求';
    await page.locator('#daily-question').fill(original);
    await page.locator('#daily-time').fill('09:00');
    await page.locator('#daily-optimize').click();
    await waiting;
    await page.locator('#daily-question').fill('用户改成另一个合成任务');
    assert.equal(await page.locator('#daily-compiled-prompt').inputValue(), '');
    release();
    const id =
      'p' +
      createHash('sha256')
        .update(JSON.stringify(['owner-schedule-compiled@1', projectId, original]))
        .digest('hex')
        .slice(0, 32);
    for (let i = 0; i < 80; i++) {
      const r = await f.request('/api/daily-watch/compile/' + id, {
        method: 'GET',
        subject: owner,
        headers: { [scopeHeader]: usageScope }
      });
      assert.equal(r.status, 200);
      if (r.body.status === 'compiled') break;
      if (i === 79) assert.fail('old compiler did not settle');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(await page.locator('#daily-question').inputValue(), '用户改成另一个合成任务');
    assert.equal(await page.locator('#daily-compiled-prompt').inputValue(), '');
    assert.match(await page.locator('#daily-compile-status').innerText(), /原需求已修改/);
    assert.deepEqual((await f.read('/api/daily-watch')).body.items, []);
    assert.equal(f.modelCalls(), 1);
    assert.equal(writes.filter((p) => p === '/api/daily-watch/compile').length, 1);
  }
);

test(
  'closing an optimizing draft creates no Watch and reopening the same request reads its original result',
  { skip: !postgres || !playwright, timeout: 45000 },
  async (t) => {
    let release, entered;
    const waiting = new Promise((resolve) => {
      entered = resolve;
    });
    const pause = new Promise((resolve) => {
      release = resolve;
    });
    t.after(() => release());
    const f = await fixture(t, 2, undefined, true, async () => {
      entered();
      await pause;
    });
    f.allowFixtureModel();
    const owner = subjects[0];
    const { projectId, usageScope } = (await f.read('/api/workspace')).body;
    const original = '合成关闭草稿需求';
    const { page, writes } = await ownerBrowser(t, f, owner);
    await page.goto(origin + '/');
    await page.locator('#office-personal-toggle').click();
    await page.locator('#schedule-management-link').click();
    const open = async () => {
      await page.getByRole('button', { name: '新建定时任务' }).click();
      await page.locator('#daily-question').fill(original);
      await page.locator('#daily-time').fill('09:00');
    };
    await open();
    await page.locator('#daily-optimize').click();
    await waiting;
    await page.locator('#schedule-cancel').click();
    await page.getByText('还没有定时任务。').waitFor();
    release();
    const id =
      'p' +
      createHash('sha256')
        .update(JSON.stringify(['owner-schedule-compiled@1', projectId, original]))
        .digest('hex')
        .slice(0, 32);
    let receipt;
    for (let i = 0; i < 80; i++) {
      const r = await f.request('/api/daily-watch/compile/' + id, {
        method: 'GET',
        subject: owner,
        headers: { [scopeHeader]: usageScope }
      });
      assert.equal(r.status, 200);
      if (r.body.status === 'compiled') {
        receipt = r.body;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(receipt, 'the already accepted compilation may settle even after closing the editor');
    await open();
    await page.locator('#daily-optimize').click();
    await page.locator('#daily-compile-status').filter({ hasText: '已优化执行提示词' }).waitFor();
    assert.equal(await page.locator('#daily-compiled-prompt').inputValue(), receipt.compiledPrompt);
    assert.equal(f.modelCalls(), 1);
    assert.deepEqual((await f.read('/api/daily-watch')).body.items, []);
    assert.equal(writes.filter((p) => p === '/api/daily-watch').length, 0);
  }
);

test(
  'account one-time Watch is idempotent, scoped and never claimed the next day',
  { skip: !postgres },
  async (t) => {
    const f = await fixture(t);
    const dir = f.projectDir(subjects[0]);
    const project = await inspectResearchProject({ projectDir: dir });
    const { openPostgresDailyWatch } = await import('../src/gui-host/daily-postgres.mts');
    let now = Date.parse('2027-03-04T17:00:00+08:00');
    const db = await openPostgresDailyWatch(
      dir,
      { workspace: project.projectId, connectionString: postgres },
      false,
      () => now
    );
    const value = {
      question: '合成执行提示词：只执行选定的研究范围',
      originalQuestion: '合成单次任务',
      localTime: '18:00',
      enabled: true,
      onceOn: '2027-03-04',
      requestId: 'w123456789abcdef012345678'
    };
    const version = project.configSha256;
    const save = () => db.save(value, undefined, { configVersion: version });
    assert.deepEqual(await save(), await save());
    assert.equal(await db.claim(version), null);
    let calls = 0;
    const { startLocalScheduledWorker } = await import('../src/gui-host/server.mts');
    const config = options(dir);
    const worker = await startLocalScheduledWorker({
      ...config,
      expectedExistingProjectId: project.projectId,
      env: { ...config.env, ETF_GUI_DAILY_AUTORUN: '1' },
      dailyClock: () => now,
      async fetchImpl(_url, { body }) {
        const { messages } = JSON.parse(body);
        assert.ok(
          messages.some((m) => typeof m.content === 'string' && m.content.includes(value.question))
        );
        assert.ok(
          messages.every(
            (m) => typeof m.content !== 'string' || !m.content.includes(value.originalQuestion)
          )
        );
        calls++;
        return Response.json({
          choices: [
            {
              message: { role: 'assistant', content: 'Synthetic scheduled answer.' },
              finish_reason: 'stop'
            }
          ]
        });
      }
    });
    t.after(() => worker.close());
    assert.equal((await f.read('/api/daily-watch')).body.autorun, true);
    now += 3600000;
    await worker.sweepDaily();
    assert.equal(calls, 1);
    assert.equal((await f.read('/api/daily-watch')).body.items[0].history[0].status, 'completed');
    const managed = (await f.read('/api/schedule-management')).body.items.find(
      (item) => item.id === value.requestId
    );
    assert.equal(managed.state, 'completed');
    assert.deepEqual(managed.latest, { date: value.onceOn, state: 'completed' });
    assert.equal(managed.capabilities.cancel, false);
    await assert.rejects(db.cancelOnce(value.requestId), { code: 'GUI_ONCE_ALREADY_CLAIMED' });
    assert.equal(await db.claim(version), null);
    now += 86400000;
    await worker.sweepDaily();
    assert.equal(calls, 1);
    assert.equal(await db.claim(version), null);
    assert.deepEqual((await f.read('/api/schedule-management', subjects[1])).body.items, []);
    assert.equal(f.modelCalls(), 0);
  }
);

// This integration requires the dedicated pgvector schema, which is absent
// from the ordinary stock-PostgreSQL runtime lane. Its owning qualification
// always supplies OPEN_ETF_TEST_ACCOUNT_MEMORY and requires the case to run.
if (process.env.OPEN_ETF_TEST_ACCOUNT_MEMORY === '1')
  test(
    'account memory captures explicit self-report and recalls it in a new authorized conversation',
    { timeout: 75000 },
    async (t) => {
      assert.ok(postgres, 'dedicated memory qualification requires its disposable PostgreSQL');
      await requireRestrictedFixture();
      assert.match(new URL(postgres).pathname, /^\/account_[a-f0-9]{12}$/);
      const names = ['OPEN_ETF_AGENT_RUNTIME_STORE', 'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL'];
      const old = Object.fromEntries(names.map((name) => [name, process.env[name]]));
      process.env[names[0]] = 'postgres';
      process.env[names[1]] = postgres;
      await mkdir('test-output', { recursive: true });
      const root = await mkdtemp(resolve('test-output/owner-account-memory-'));
      const { accountRequestSession } = await import('../src/account/site.mts');
      const { createResearchProject } = await import('../src/research-project/project.mts');
      const { prepareGuiLiveConfig } = await import('../src/gui-host/live-config.mts');
      const { initializeEmptyDaily } = await import('../src/gui-host/migrate-daily.mts');
      const { OPENAI_RESPONSES_ENDPOINT, OPENAI_RESPONSES_MODEL, OWNER_OPENAI_PRIMARY_PROFILE } =
        await import('../src/providers/openai-responses.mts');
      const { OWNER_MEMORY_PROPOSAL_TOOL } =
        await import('../src/owner-memory/conversation-capture.mts');
      const env = { ETF_OPENAI_API_KEY: 'synthetic-only-no-provider' };
      const liveConfig = {
        ownerOpenAIPrimary: OWNER_OPENAI_PRIMARY_PROFILE,
        gateway: {
          provider: 'openai-direct',
          protocol: 'responses',
          endpoint: OPENAI_RESPONSES_ENDPOINT,
          model: OPENAI_RESPONSES_MODEL,
          apiKeyEnv: 'ETF_OPENAI_API_KEY',
          maxOutputTokens: 1024
        },
        limits: { model: 4, maxRounds: 4 }
      };
      const fact = '我买了虚构的北辰指数基金',
        write = '请记住：' + fact,
        query = '我买了什么',
        noProposal = '请记住我偏好每周检查一次',
        sensitive = '请记住我的合成账户余额123元';
      const thirdPersonPreference = '用户偏好答复先给结论，再举例';
      const narrowPreferenceQuestion = '我偏好什么？';
      const passPreference = 'fixture: prefers concise answers';
      const passReply = '合成答复：此前自述偏好简洁回答。';
      const seen = [];
      let active = true,
        app;
      const mounts = [];
      t.after(async () => {
        try {
          if (app) await app.close();
          else for (const mount of mounts) await mount.close();
        } finally {
          for (const name of names) {
            if (old[name] === undefined) delete process.env[name];
            else process.env[name] = old[name];
          }
          await rm(root, { force: true, recursive: true });
        }
      });
      const preparedWorkspaces = new Map();
      for (const subject of subjects) {
        const slug = accountProjectBasename(subject);
        const projectDir = join(root, slug);
        const { projectId } = await createResearchProject({
          directory: projectDir,
          config: prepareGuiLiveConfig(liveConfig, env).config
        });
        await initializeEmptyDaily(projectDir);
        const mounted = await createLocalGuiWorkspace({
          projectDir,
          expectedExistingProjectId: projectId,
          processRole: 'web',
          origin,
          env,
          liveConfig,
          accountOwnerSession: (req) => accountRequestSession(req, subject),
          async fetchImpl(url, { body }) {
            assert.equal(String(url), OPENAI_RESPONSES_ENDPOINT);
            const request = JSON.parse(body);
            const inputs = request.input;
            const text = inputs
              .filter((item) => item.role === 'user')
              .map((i) => i.content)
              .join('\n');
            const proposal = request.tools.some((tool) => tool.name === OWNER_MEMORY_PROPOSAL_TOOL);
            const reference = inputs.find(
              (item) =>
                item.role === 'user' &&
                typeof item.content === 'string' &&
                item.content.startsWith('{"type":"owner-memory-reference"')
            );
            const results = inputs.filter((item) => item.type === 'function_call_output');
            const references = reference ? JSON.parse(reference.content).items : [];
            seen.push({ subject, proposal, reference: references });
            let output;
            if (text.includes(write) && !results.length) {
              assert.equal(proposal, true);
              output = {
                type: 'function_call',
                status: 'completed',
                call_id: 'call_memory_fixture',
                name: OWNER_MEMORY_PROPOSAL_TOOL,
                arguments: JSON.stringify({
                  decision: 'explicit',
                  category: 'preference',
                  start: write.indexOf(fact),
                  end: write.indexOf(fact) + fact.length
                })
              };
            } else {
              if (text.includes(write)) {
                const result = JSON.parse(results.at(-1).output).value;
                assert.ok(['saved', 'already-saved'].includes(result.status));
              }
              if (text.includes(sensitive)) assert.equal(proposal, false);
              output = {
                type: 'message',
                status: 'completed',
                role: 'assistant',
                content: [
                  {
                    type: 'output_text',
                    text: references.includes(passPreference)
                      ? passReply
                      : references.includes(thirdPersonPreference)
                        ? '合成答复：此前自述的答复偏好是先给结论，再举例。'
                        : reference
                          ? '这是您之前自述的购买记录。'
                          : '合成答复，不证明已保存。'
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
        });
        preparedWorkspaces.set(slug, mounted);
        mounts.push(mounted);
      }
      app = await startAccountSite({
        origin,
        preparedWorkspaces,
        auth: {
          async handler() {
            assert.fail('unexpected auth mutation');
          },
          async getSession(headers) {
            const owner = subjects.find((id) => headers.get('cookie') === cookie(id));
            return active && owner ? { user: { id: owner } } : null;
          }
        }
      });
      const workspace = Object.fromEntries(
        await Promise.all(
          subjects.map(async (subject) => [
            subject,
            (await http(app, '/api/workspace', { subject })).body
          ])
        )
      );
      for (const subject of subjects)
        assert.ok(workspace[subject].capabilities.includes('owner-memory-capture'));
      const list = (subject) =>
        http(app, '/api/owner/memories', {
          subject,
          headers: { [scopeHeader]: workspace[subject].usageScope }
        });
      async function turn(subject, question) {
        const created = await http(app, '/api/conversations', {
          subject,
          method: 'POST',
          body: {}
        });
        assert.equal(created.status, 201);
        const id = created.body.id,
          messageId = 'fixture-memory';
        const sent = await http(app, '/api/conversations/' + id + '/messages', {
          subject,
          method: 'POST',
          body: { messageId, question }
        });
        assert.equal(sent.status, 202, JSON.stringify(sent.body));
        for (let i = 0; i < 150; i++) {
          const detail = await http(app, '/api/conversations/' + id, { subject });
          const message = detail.body?.messages?.find((m) => m.id === messageId);
          if (message && !message.working && message.status === 'completed')
            return { ...message, fixtureConversationId: id };
          if (message?.status === 'failed') assert.fail('synthetic account memory turn failed');
          await new Promise((r) => setTimeout(r, 40));
        }
        assert.fail('account memory turn did not complete');
      }
      // The previous external preview host advertised import even though the
      // native Account mount did not. Exercise the actual signed-in route,
      // its existing scope/transaction, and the same subsequent recall path.
      const nativeList = await list(subjects[0]);
      assert.equal(nativeList.status, 200);
      assert.equal(nativeList.body.memoryImport, true);
      assert.deepEqual(nativeList.body.memories, []);
      const invoke = (subject, data, binding = workspace[subject]?.usageScope) =>
        http(app, '/api/owner/memories/import', {
          subject,
          method: 'POST',
          body: data,
          headers: binding ? { [scopeHeader]: binding } : {}
        });
      const beforeImport = seen.length;
      const generate = {
        action: 'memory_import.generate_prompt',
        scopes: ['investment', 'communication'],
        intent: '生成记忆提示词'
      };
      assert.equal((await invoke(undefined, generate)).status, 401);
      assert.equal(
        (await invoke(subjects[1], generate, workspace[subjects[0]].usageScope)).status,
        412
      );
      const generated = await invoke(subjects[0], generate);
      assert.equal(generated.status, 200);
      assert.match(generated.body.prompt, /第三人称/);
      const importedFact = '我偏好答复先给结论，再举例';
      const previewRequest = {
        action: 'memory_import.preview',
        assistant: 'ChatGPT',
        ticket: generated.body.ticket,
        paste: [
          importedFact + '。',
          '海棠备用金用于2027年9月学费，仅这一笔要控制波动',
          '推断：整体保守',
          '密码 SYNTHETIC_FIXTURE'
        ].join('\n')
      };
      assert.equal((await invoke(subjects[1], previewRequest)).status, 400);
      const preview = await invoke(subjects[0], previewRequest);
      assert.equal(preview.status, 200);
      assert.deepEqual(
        preview.body.cards.map((card) => card.status),
        ['add', 'add', 'review', 'skip']
      );
      assert.doesNotMatch(JSON.stringify(preview.body), /SYNTHETIC_FIXTURE/);
      assert.deepEqual((await list(subjects[0])).body.memories, []);
      const confirm = {
        action: 'memory_import.confirm',
        batch: preview.body.batch,
        selected: [0]
      };
      assert.equal((await invoke(subjects[1], confirm)).status, 400);
      const confirmed = await Promise.all([
        invoke(subjects[0], confirm),
        invoke(subjects[0], confirm)
      ]);
      assert.ok(confirmed.every((r) => r.status === 200));
      assert.equal(confirmed.filter((r) => r.body.replay).length, 1);
      assert.deepEqual(
        confirmed.find((r) => r.body.items).body.items.map((i) => i.status),
        ['saved', 'skipped', 'review', 'skipped']
      );
      const persisted = (await list(subjects[0])).body.memories;
      assert.equal(persisted.length, 1);
      assert.equal(persisted[0].body, importedFact);
      assert.equal(persisted[0].source.kind, 'import');
      assert.equal(persisted[0].source.ref, 'import:' + preview.body.batch + ':0');
      assert.deepEqual((await list(subjects[1])).body.memories, []);
      const lookup = {
        action: 'memory_import.receipt',
        batch: preview.body.batch,
        selected: confirm.selected
      };
      const historical = await invoke(subjects[0], lookup);
      assert.equal(historical.status, 200);
      assert.equal(historical.body.state, 'completed');
      assert.deepEqual(historical.body.receipt.items, [
        { index: 0, status: 'saved', id: persisted[0].id, version: 1 },
        { index: 1, status: 'skipped' },
        { index: 2, status: 'review' },
        { index: 3, status: 'skipped' }
      ]);
      assert.equal((await invoke(subjects[0], { ...lookup, selected: [1] })).status, 400);
      assert.equal((await invoke(undefined, lookup)).status, 401);
      assert.deepEqual((await invoke(subjects[1], lookup)).body, {
        batch: preview.body.batch,
        state: 'unknown'
      });
      assert.doesNotMatch(JSON.stringify(historical.body), /SYNTHETIC_FIXTURE|reason|body/);
      // The actual fixture runs with the existing restricted role. Even without
      // an application-side workspace filter, RLS must scope a cold SQL read.
      const receiptScope = (subject) =>
        createHash('sha256')
          .update(JSON.stringify(['account-memory@1', workspace[subject].projectId]))
          .digest('hex');
      const rawReceipts = (subject) =>
        withPostgresRuntimeScope(
          postgres,
          {
            scope: receiptScope(subject),
            readOnly: true
          },
          (tx) =>
            tx.query('SELECT batch_id FROM owner_memory_import_receipts WHERE batch_id=$1', [
              lookup.batch
            ])
        );
      assert.deepEqual((await rawReceipts(subjects[0])).rows, [{ batch_id: lookup.batch }]);
      assert.deepEqual((await rawReceipts(subjects[1])).rows, []);

      assert.equal(seen.length, beforeImport, 'import must not call a model');
      await turn(subjects[0], '我偏好什么？');
      assert.deepEqual(seen.at(-1).reference, [importedFact]);
      await turn(subjects[1], '我偏好什么？');
      assert.deepEqual(seen.at(-1).reference, []);
      const undo = { action: 'memory_import.undo', batch: preview.body.batch };
      assert.equal((await invoke(subjects[1], undo)).status, 400);
      const undone = await invoke(subjects[0], undo);
      assert.equal(undone.status, 200);
      assert.deepEqual(undone.body.removed, [persisted[0].id]);
      assert.deepEqual((await list(subjects[0])).body.memories, []);
      assert.deepEqual((await invoke(subjects[0], lookup)).body, historical.body);
      await turn(subjects[0], '我偏好什么？');
      assert.deepEqual(seen.at(-1).reference, []);

      // The native import asks for third-person text. Only the existing
      // explicit preference question may use a unique confirmed communication
      // record when its original strict search had no match. Real PG/readback
      // and actual admitted provider payload; provider answers are synthetic.
      async function originalAnswer(subject, question) {
        const message = await turn(subject, question);
        const body = await http(
          app,
          '/api/conversations/' +
            message.fixtureConversationId +
            '/messages/' +
            message.id +
            '/body',
          { subject }
        );
        assert.equal(body.status, 200);
        return { text: body.body.body.text, references: seen.at(-1).reference };
      }
      const before = await originalAnswer(subjects[0], narrowPreferenceQuestion);
      assert.deepEqual(before, { text: '合成答复，不证明已保存。', references: [] });
      const next = await invoke(subjects[0], generate);
      assert.equal(next.status, 200);
      const previewAll = await invoke(subjects[0], {
        ...previewRequest,
        assistant: 'Claude',
        ticket: next.body.ticket,
        paste: [
          thirdPersonPreference,
          '用户长期关注蓝杉指数基金',
          'The user plans to invest in the Cedar reserve for tuition',
          '推断：整体保守'
        ].join('\n')
      });
      assert.equal(previewAll.status, 200);
      assert.deepEqual(
        previewAll.body.cards.map((card) => card.status),
        ['add', 'add', 'add', 'review']
      );
      assert.deepEqual(await originalAnswer(subjects[0], narrowPreferenceQuestion), before);
      const all = await invoke(subjects[0], {
        action: 'memory_import.confirm',
        batch: previewAll.body.batch,
        selected: [0, 1, 2]
      });
      assert.equal(all.status, 200);
      assert.deepEqual(
        all.body.items.map((item) => item.status),
        ['saved', 'saved', 'saved', 'review']
      );
      const savedAll = (await list(subjects[0])).body.memories;
      assert.equal(savedAll.length, 3);
      const after = await originalAnswer(subjects[0], narrowPreferenceQuestion);
      assert.deepEqual(after, {
        text: '合成答复：此前自述的答复偏好是先给结论，再举例。',
        references: [thirdPersonPreference]
      });
      assert.deepEqual(await originalAnswer(subjects[1], narrowPreferenceQuestion), before);
      for (const unrelated of [
        '用户长期关注的天气信息在哪里查？',
        'The user plans to bake a cake, what ingredients are needed?',
        'What animals live in their reserve?',
        '请解释什么是复利',
        '海棠备用金和我的另一笔钱，讨论前还需要确认什么？'
      ]) {
        await turn(subjects[0], unrelated);
        assert.deepEqual(seen.at(-1).reference, [], unrelated);
      }
      // Multiple current communication imports do not authorize guessing.
      const conflictTicket = await invoke(subjects[0], generate);
      const conflictPreview = await invoke(subjects[0], {
        ...previewRequest,
        ticket: conflictTicket.body.ticket,
        paste: '用户偏好答复尽量简短'
      });
      assert.equal(conflictPreview.status, 200);
      const conflicting = await invoke(subjects[0], {
        action: 'memory_import.confirm',
        batch: conflictPreview.body.batch,
        selected: [0]
      });
      assert.equal(conflicting.status, 200);
      assert.equal(conflicting.body.items[0].status, 'saved');
      assert.deepEqual(await originalAnswer(subjects[0], narrowPreferenceQuestion), before);

      // The real native management list is bounded and also contains disabled
      // manual rows. Qualify the exact hidden-conflict boundary in the same
      // disposable scoped database with the existing store, using synthetic
      // disabled filler records (never recalled or sent to the provider).
      const { createOwnerMemoryStore, OWNER_MEMORY_LIST_LIMIT } =
        await import('../src/owner-memory/pg.mts');
      const memoryScope = createHash('sha256')
        .update(JSON.stringify(['account-memory@1', workspace[subjects[0]].projectId]))
        .digest('hex');
      const fixtureStore = (tx) =>
        createOwnerMemoryStore({
          db: tx,
          dimensions: 1024,
          embeddingSpace: 'account-char-bigram@1',
          embed: async () => Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0))
        });
      const fillers = await withPostgresRuntimeScope(
        postgres,
        { scope: memoryScope },
        async (tx) => {
          const store = fixtureStore(tx);
          const rows = [];
          for (let index = 0; index < OWNER_MEMORY_LIST_LIMIT - 1; index++)
            rows.push(
              await store.create(memoryScope, '合成的分页隔离记录 ' + index, { enabled: false })
            );
          return rows;
        }
      );
      const page = (await list(subjects[0])).body.memories;
      assert.equal(page.length, OWNER_MEMORY_LIST_LIMIT);
      assert.ok(!page.some((record) => record.body === thirdPersonPreference));
      assert.ok(
        page.some((record) => record.id === conflicting.body.items[0].id && record.enabled)
      );
      // The visible page now appears to have one preference. The older
      // conflicting record still exists, so the full page cannot admit it.
      await withPostgresRuntimeScope(
        postgres,
        { scope: memoryScope, readOnly: true },
        async (tx) => {
          const older = await fixtureStore(tx).get(
            memoryScope,
            savedAll.find((r) => r.body === thirdPersonPreference).id
          );
          assert.equal(older?.enabled, true);
        }
      );
      assert.deepEqual(await originalAnswer(subjects[0], narrowPreferenceQuestion), before);
      await withPostgresRuntimeScope(postgres, { scope: memoryScope }, async (tx) => {
        const store = fixtureStore(tx);
        for (const filler of fillers)
          assert.equal(await store.remove(memoryScope, filler.id, filler.version), true);
      });
      assert.equal((await list(subjects[0])).body.memories.length, savedAll.length + 1);
      assert.equal(
        (
          await invoke(subjects[0], {
            action: 'memory_import.undo',
            batch: conflictPreview.body.batch
          })
        ).status,
        200
      );
      assert.deepEqual(await originalAnswer(subjects[0], narrowPreferenceQuestion), after);
      const removed = await invoke(subjects[0], {
        action: 'memory_import.undo',
        batch: previewAll.body.batch
      });
      assert.equal(removed.status, 200);
      assert.deepEqual(removed.body.removed.sort(), savedAll.map((record) => record.id).sort());
      assert.deepEqual(await originalAnswer(subjects[0], narrowPreferenceQuestion), before);
      assert.deepEqual((await list(subjects[0])).body.memories, []);

      // Pass #305 synthetic handoff only. The isolated test explicitly copies
      // one previewed preference into the existing Account import operation;
      // this is not an automatic Pass write, a real account, or a new route.
      const { previewPassBriefingCopy } =
        await import('../src/owner-memory/pass-briefing-preview.mts');
      const { projectMemoryActionCard } = await import('../src/actions/workspace-card.mts');
      const passQuestion = 'What do I prefer?';
      const passConversations = new Set();
      async function passAnswer(subject) {
        const priorRequests = seen.length;
        const message = await turn(subject, passQuestion);
        assert.equal(passConversations.has(message.fixtureConversationId), false);
        passConversations.add(message.fixtureConversationId);
        assert.ok(seen.length > priorRequests, 'fresh synthetic provider request required');
        assert.equal(seen.at(-1).subject, subject);
        // The existing proposal tool can be offered on an ordinary question.
        // Eligibility is not a tool invocation or evidence of a memory write.
        assert.notEqual(message.memoryCapture?.status, 'saved');
        const answer = await http(
          app,
          '/api/conversations/' +
            message.fixtureConversationId +
            '/messages/' +
            message.id +
            '/body',
          { subject }
        );
        assert.equal(answer.status, 200);
        return { text: answer.body.body.text, references: seen.at(-1).reference };
      }
      const absentPass = { text: '合成答复，不证明已保存。', references: [] };
      assert.deepEqual(await passAnswer(subjects[0]), absentPass);
      const beforePassPreview = seen.length;
      const passPacket = await readFile(
        new URL('./fixtures/pass-startup-briefing.synthetic.json', import.meta.url),
        'utf8'
      );
      const passPreview = previewPassBriefingCopy(
        passPacket,
        {
          ownerId: 'fixture-owner-agent-integration',
          memberId: 'fixture-member-main',
          briefingSha256: '9db8eb50ef68dd06bdb8e8adfdbf8f09807c9ebf0397b8496b30c842d2709592'
        },
        ['communication'],
        []
      );
      assert.equal(passPreview.canPersist, false);
      assert.equal(passPreview.sourceAuthenticated, false);
      assert.equal(passPreview.localVaultCurrentVerified, false);
      assert.equal(passPreview.records.length, 2);
      const [selectedPass] = passPreview.records.filter((r) => r.candidate.status === 'add');
      assert.equal(passPreview.records.filter((r) => r.candidate.status === 'add').length, 1);
      assert.equal(selectedPass.candidate.body, passPreference);
      assert.equal(selectedPass.source.recordId, 'e666d3cc-a953-44ed-97a5-da808c3a183a');
      assert.equal(selectedPass.source.revision, 1);
      assert.equal(
        selectedPass.source.sha256,
        '7f415334d0aeb6e904dc237a44d9cdb6bef0123eec2ccb8d0ede211eb7932e3d'
      );
      assert.equal(selectedPass.canPersist, false);
      const passTicket = await invoke(subjects[0], { ...generate, scopes: ['communication'] });
      assert.equal(passTicket.status, 200);
      // Model a human choosing and pasting the single safe fixture text.
      const passDraft = await invoke(subjects[0], {
        action: 'memory_import.preview',
        assistant: '其他助手',
        ticket: passTicket.body.ticket,
        paste: selectedPass.candidate.body
      });
      assert.equal(passDraft.status, 200);
      assert.deepEqual(
        passDraft.body.cards.map((card) => card.status),
        ['add']
      );
      assert.equal(passDraft.body.cards[0].body, passPreference);
      assert.deepEqual((await list(subjects[0])).body.memories, []);
      assert.equal(seen.length, beforePassPreview, 'both previews must not call the provider');
      assert.deepEqual(await passAnswer(subjects[0]), absentPass);
      const beforePassConfirm = seen.length;
      const passConfirm = {
        action: 'memory_import.confirm',
        batch: passDraft.body.batch,
        selected: [0]
      };
      assert.equal((await invoke(subjects[1], passConfirm)).status, 400);
      const passSaved = await invoke(subjects[0], passConfirm);
      assert.equal(passSaved.status, 200);
      assert.equal(passSaved.body.batch, passDraft.body.batch);
      assert.equal(passSaved.body.items.length, 1);
      const [passItem] = passSaved.body.items;
      assert.equal(passItem.status, 'saved');
      assert.equal(passItem.version, 1);
      assert.equal(passItem.body, passPreference);
      const passRows = (await list(subjects[0])).body.memories;
      assert.equal(passRows.length, 1);
      assert.equal(passRows[0].id, passItem.id);
      assert.equal(passRows[0].version, passItem.version);
      assert.equal(passRows[0].body, passItem.body);
      assert.equal(passRows[0].sha256, createHash('sha256').update(passPreference).digest('hex'));
      assert.equal(passRows[0].source.kind, 'import');
      assert.equal(passRows[0].source.ref, 'import:' + passDraft.body.batch + ':0');
      assert.deepEqual((await list(subjects[1])).body.memories, []);
      // Test the #968 projection against the independently read-back receipt.
      // The real import endpoint still returns its native batch/items receipt;
      // this assertion does not claim that Account import renders action cards.
      const passCard = projectMemoryActionCard({
        decision: 'explicit',
        status: passItem.status,
        id: passRows[0].id,
        version: passRows[0].version,
        body: passRows[0].body
      });
      assert.deepEqual(passCard, {
        schemaVersion: 'workspace-action-card@1',
        type: 'memory-update',
        status: 'succeeded',
        object: { type: 'owner-memory', id: passItem.id },
        decision: 'explicit',
        body: passPreference,
        receipt: { id: passItem.id, version: passItem.version }
      });
      assert.equal(seen.length, beforePassConfirm, 'confirmed import must not call the provider');
      assert.deepEqual(await passAnswer(subjects[0]), {
        text: passReply,
        references: [passPreference]
      });
      assert.deepEqual(await passAnswer(subjects[1]), absentPass);
      assert.deepEqual((await list(subjects[0])).body.memories, passRows);
      assert.deepEqual((await list(subjects[1])).body.memories, []);
      const passUndo = { action: 'memory_import.undo', batch: passDraft.body.batch };
      assert.equal((await invoke(subjects[1], passUndo)).status, 400);
      const passUndone = await invoke(subjects[0], passUndo);
      assert.equal(passUndone.status, 200);
      assert.deepEqual(passUndone.body.removed, [passItem.id]);
      assert.deepEqual((await list(subjects[0])).body.memories, []);
      assert.deepEqual(await passAnswer(subjects[0]), absentPass);
      assert.equal(passConversations.size, 5);

      const receipt = await turn(subjects[0], write);
      assert.equal(receipt.memoryCapture?.status, 'saved');
      assert.equal(receipt.memoryCapture.body, fact);
      assert.deepEqual(receipt.actionCards, [
        {
          schemaVersion: 'workspace-action-card@1',
          type: 'memory-update',
          status: 'succeeded',
          object: { type: 'owner-memory', id: receipt.memoryCapture.id },
          decision: receipt.memoryCapture.decision,
          body: fact,
          receipt: { id: receipt.memoryCapture.id, version: receipt.memoryCapture.version }
        }
      ]);
      const first = (await list(subjects[0])).body.memories;
      assert.equal(first.length, 1);
      assert.equal(first[0].body, fact);
      const source = await http(app, '/api/owner/memories/' + first[0].id + '/source', {
        subject: subjects[0],
        headers: { [scopeHeader]: workspace[subjects[0]].usageScope }
      });
      assert.equal(source.body.source.kind, 'conversation');
      assert.equal((await turn(subjects[0], write)).memoryCapture?.status, 'saved');
      assert.equal((await list(subjects[0])).body.memories.length, 1);
      assert.equal((await turn(subjects[0], noProposal)).memoryCapture?.status, 'not-saved');
      await turn(subjects[0], sensitive);
      assert.equal((await list(subjects[0])).body.memories.length, 1);
      const recallQuestions = [
        query,
        '我买了什么基金？',
        '我之前告诉过你我买了哪只基金？',
        '我买过哪只基金'
      ];
      for (const question of recallQuestions) {
        await turn(subjects[0], question);
        assert.deepEqual(seen.at(-1).reference, [fact], question);
        await turn(subjects[1], question);
        assert.deepEqual(seen.at(-1).reference, [], question);
      }
      const newConversation = await http(app, '/api/conversations', {
        subject: subjects[0],
        method: 'POST',
        body: {}
      });
      const callsBeforePortfolio = seen.length;
      const blockedPortfolio = await http(
        app,
        '/api/conversations/' + newConversation.body.id + '/messages',
        {
          subject: subjects[0],
          method: 'POST',
          body: { messageId: 'fixture-holdings', question: '查一下我当前实际持仓' }
        }
      );
      assert.equal(blockedPortfolio.status, 400);
      assert.equal(blockedPortfolio.body.error, 'LOCAL_PORTFOLIO_QUERY_REQUIRED');
      assert.equal(seen.length, callsBeforePortfolio);
      assert.equal((await list(subjects[1])).body.memories.length, 0);
      const disabled = await http(app, '/api/owner/memories/' + first[0].id, {
        subject: subjects[0],
        method: 'PATCH',
        body: { version: first[0].version, enabled: false },
        headers: { [scopeHeader]: workspace[subjects[0]].usageScope }
      });
      assert.equal(disabled.status, 200);
      await turn(subjects[0], query);
      assert.deepEqual(seen.at(-1).reference, []);
      active = false;
      assert.equal((await list(subjects[0])).status, 401);
    }
  );

test(
  'signed-in Owner archives a recurring Watch through the actual scoped HTTP route',
  {
    skip: !postgres && 'requires disposable PostgreSQL',
    timeout: 75000
  },
  async (t) => {
    const f = await fixture(t);
    const owner = subjects[0];
    const workspace = (await f.read('/api/workspace', owner)).body;
    const headers = { [scopeHeader]: workspace.usageScope };
    const call = (path, body, subject = owner, scope = headers) =>
      f.request(path, { subject, method: 'POST', body, headers: scope });
    const input = { question: 'Synthetic archive fixture', localTime: '09:00', enabled: true };
    const first = await call('/api/daily-watch', input);
    assert.equal(first.status, 201);
    const path = '/api/daily-watch/' + first.body.id + '/archive';
    assert.equal((await f.request(path, { method: 'POST', body: {}, headers })).status, 401);
    assert.equal((await call(path, {}, subjects[1])).status, 412);
    assert.equal((await call(path, {}, owner, {})).status, 412);
    assert.equal((await call(path, { enabled: false })).status, 400);
    assert.equal(
      (await f.read('/api/schedule-management', owner)).body.items[0].capabilities.delete,
      true
    );
    const result = await call(path, {});
    assert.equal(result.status, 200);
    assert.equal(result.body.id, first.body.id);
    assert.equal(result.body.archived, true);
    assert.equal(result.body.enabled, false);
    assert.deepEqual((await call(path, {})).body, result.body);
    assert.equal((await call('/api/daily-watch/' + first.body.id, input)).status, 409);
    assert.deepEqual((await f.read('/api/schedule-management', owner)).body.items, []);
    const history = (await f.read('/api/daily-watch', owner)).body.items;
    assert.equal(history[0].archived, true);
    assert.deepEqual(history[0].history, []);
    assert.deepEqual((await f.read('/api/daily-watch', subjects[1])).body.items, []);
    assert.equal(f.modelCalls(), 0);
  }
);
