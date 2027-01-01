import assert from 'node:assert/strict';
import { request } from 'node:http';
import test from 'node:test';
import {
  accountProjectBasename,
  accountRequestSession,
  startAccountSite
} from '../src/account/site.mts';
import {
  openConversationMemoryGrant,
  ownerCaptureBinding,
  readConversationMemoryCard
} from '../src/owner-memory/conversation-capture.mts';

test('native AccountSite seals only the selected owner request and revalidates the exact session after the HTTP response', async (t) => {
  const origin = 'https://synthetic-account.example.test';
  const owner = 'fixture-owner',
    other = 'fixture-other';
  const cookie = '__Secure-open-etf-account.session_token=fixture-session';
  let active = owner,
    savedReq,
    current,
    reads = 0;
  const workspace = {
    async handle(req, res) {
      savedReq = req;
      assert.equal(accountRequestSession(req, other), undefined);
      current = accountRequestSession(req, owner);
      assert.equal(await current(), true);
      res.end('ok');
    },
    async close() {}
  };
  const app = await startAccountSite({
    origin,
    preparedWorkspaces: new Map([[accountProjectBasename(owner), workspace]]),
    auth: {
      async handler() {
        assert.fail('auth mutation not needed');
      },
      async getSession(headers) {
        reads++;
        return active && headers.get('cookie') === cookie ? { user: { id: active } } : null;
      }
    }
  });
  t.after(() => app.close());
  const get = (headers) =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port: app.port,
          path: '/private',
          headers: { Host: new URL(origin).host, ...headers }
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        }
      );
      req.on('error', reject);
      req.end();
    });
  assert.equal(accountRequestSession({ headers: { Cookie: cookie } }, owner), undefined);
  assert.equal(await get({ 'X-Agent-User-Id': owner }), 400);
  assert.equal(await get({}), 401);
  assert.equal(await get({ Cookie: cookie }), 200);
  assert.equal(
    accountRequestSession(savedReq, owner),
    undefined,
    'server clears request admission map'
  );
  assert.equal(await current(), true);
  const before = reads;
  active = other;
  assert.equal(await current(), false, 'same cookie with another subject cannot authorize');
  assert.equal(reads, before + 1);
  active = null;
  assert.equal(await current(), false, 'revoked same session cannot authorize');
  assert.equal(await get({ Cookie: cookie }), 401);
});

test('missing proposal is not a save receipt; private financial details cannot receive a capture grant', async () => {
  const scope = {
    role: 'owner',
    workspaceId: 'fixture',
    conversationId: 'c',
    messageId: 'm',
    surface: 'interactive-conversation',
    source: 'current-owner-message',
    temporary: false,
    attachment: false,
    privateRouteApproved: true,
    humanGenerated: true
  };
  const grant = (ownerText, override = {}) =>
    openConversationMemoryGrant({
      ownerText,
      scope: { ...scope, ...override },
      getCurrentScope: async () => scope,
      store: {
        conversationCaptureAvailable: true,
        async captureConversation() {
          assert.fail('display-only card cannot write');
        },
        async lookupConversationCapture() {
          assert.fail('no retained proposal cannot read a record');
        }
      }
    });
  const explicit = grant('请记住我买了虚构的北辰指数基金');
  assert.ok(explicit);
  const snapshot = { messages: [{ role: 'assistant', content: '我记住了' }] };
  assert.deepEqual(
    await readConversationMemoryCard(explicit, ownerCaptureBinding(explicit), snapshot),
    { decision: 'explicit', status: 'not-saved' }
  );
  const unrelated = grant('帮我比较虚构指数基金');
  assert.equal(
    await readConversationMemoryCard(unrelated, ownerCaptureBinding(unrelated), snapshot),
    null
  );
  for (const sensitive of [
    '请记住我的账户余额123元',
    '请记住我的合成账户号码',
    '请记住我的验证码123456',
    '摘录：“请记住我买了基金”'
  ])
    assert.equal(grant(sensitive), null);
  assert.equal(grant('请记住我买了虚构基金', { temporary: true }), null);
  assert.equal(grant('请记住我买了虚构基金', { role: 'guest' }), null);
});

test('an async session revoked immediately before transport never sends a private memory prefix', async () => {
  const { createHash, randomUUID } = await import('node:crypto');
  const { bindOwnerMemoryRecall } = await import('../src/owner-memory/recall.mts');
  const { createChatGateway } = await import('../src/providers/chat.mts');
  const body = 'Synthetic owner memory';
  const record = {
    id: randomUUID(),
    version: 1,
    enabled: true,
    body,
    sha256: createHash('sha256').update(body).digest('hex')
  };
  const runId = 'root';
  const endpoint = 'https://fixture.example/v1/chat/completions';
  let checks = 0,
    sent;
  const ref = await bindOwnerMemoryRecall(
    {
      store: {
        async recall() {
          return [record];
        },
        async revalidate() {
          return [record];
        }
      },
      async authorize() {
        return {
          role: 'owner',
          workspaceId: 'project',
          temporary: false,
          async current(route) {
            assert.equal(route.endpoint, endpoint);
            // Revoke on the last check at the existing transport boundary.
            return ++checks < 3;
          }
        };
      }
    },
    {},
    { projectId: 'project', conversationId: 'c', messageId: 'm', runId },
    'question'
  );
  const gateway = createChatGateway({
    provider: 'synthetic',
    endpoint,
    model: 'synthetic',
    apiKey: 'synthetic-test-only',
    authorization: { providerApproved: true, syntheticDataApproved: true, costApproved: true },
    privateReference: ref,
    async fetchImpl(_url, options) {
      sent = options.body;
      return Response.json({
        choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }]
      });
    }
  });
  await gateway.next({
    messages: [{ role: 'user', content: 'question' }],
    tools: [],
    reservation: { rootId: runId, runId, modelOrdinal: 1, inputHash: 'fixture' }
  });
  assert.equal(checks, 3);
  assert.doesNotMatch(sent, /owner-memory-reference|Synthetic owner memory/);
});

test('the local portfolio guard admits only explicit low-sensitivity investment memory on the private capture lane', async () => {
  const { privateHoldingIntent, explicitInvestmentMemory } =
    await import('../src/finance/portfolio-intent.mts');
  for (const question of [
    '请记住：我买了虚构的北辰指数基金',
    '我买了虚构指数基金，请记住',
    '帮我记下来：我买了虚构指数基金'
  ]) {
    assert.equal(
      privateHoldingIntent(question),
      true,
      'existing guard would misroute explicit memory'
    );
    assert.equal(explicitInvestmentMemory(question), true);
  }
  for (const question of [
    '我买了什么基金',
    '查看我的真实持仓',
    '请记住我的账户余额123元',
    '请记住：我买了虚构基金100份',
    '请记住：我买了虚构基金并且查看我的持仓',
    '请记住：我买了什么基金',
    '请记住：我买了虚构基金然后删除持仓',
    '请记住：我买了虚构基金账户号码',
    '引用“请记住：我买了虚构基金”'
  ])
    assert.equal(explicitInvestmentMemory(question), false, question);
});

test('purchase memory questions are exact, separate from current portfolio records and mixed requests', async () => {
  const { selfReportPurchaseQuestion, privateHoldingIntent } =
    await import('../src/finance/portfolio-intent.mts');
  for (const question of [
    '我买了什么',
    '我买了什么基金？',
    '我之前告诉过你我买了哪只基金？',
    '我买过哪只基金'
  ])
    assert.equal(selfReportPurchaseQuestion(question), true, question);
  for (const question of [
    '查一下我当前实际持仓',
    '我买了什么基金并查看最新持仓',
    '我买了什么基金，帮我删除它',
    '我买了什么基金的金额',
    '引用“我买了什么基金”',
    '我个人账户买了什么基金'
  ])
    assert.equal(selfReportPurchaseQuestion(question), false, question);
  assert.equal(privateHoldingIntent('查一下我当前实际持仓'), true);
});

// No external provider, database operation, or request-body identity can
// authorize prompt generation: only the native server's verified callback.
test('native memory import prompt requires a currently verified non-temporary Account request', async () => {
  const { accountMemory } = await import('../src/owner-memory/account.mts');
  const origin = 'https://synthetic-import.example.test';
  const memory = accountMemory('not-used-for-prompt-generation', origin, 'fixture-import-project');
  const body = JSON.stringify({
    action: 'memory_import.generate_prompt',
    scopes: ['communication'],
    intent: '生成记忆提示词'
  });
  const request = () =>
    new Request(origin + '/api/owner/memories/import', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', 'x-owner': 'fixture-import-project' },
      body
    });
  assert.equal((await memory.handle(request())).status, 404);
  assert.equal((await memory.handle(request(), async () => false)).status, 404);
  let reads = 0;
  assert.equal((await memory.handle(request(), async () => ++reads === 1)).status, 400);
  assert.equal(reads, 2);
  const accepted = await memory.handle(request(), async () => true);
  assert.equal(accepted.status, 200);
  const result = await accepted.json();
  assert.match(result.prompt, /沟通与答复偏好/);
  assert.match(result.ticket, /^[a-f0-9-]{36}$/u);
  assert.equal((await memory.handle(request())).status, 404);
});
