import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';

// A separate Node test process exercises actual business modules, not just
// the relocated regex or a mock import graph. No UI or Workspace host exists.
test('memory and confirmed portfolio reads work when every GUI source module is unavailable', async (t) => {
  const forbidden = ['gui', 'gui-host', 'account-ui', 'guest-ui'].map(
    (name) => new URL('../src/' + name + '/', import.meta.url).href
  );
  const hooks = registerHooks({
    load(url, context, next) {
      if (forbidden.some((prefix) => url.startsWith(prefix)))
        throw Error('Investment business path loaded GUI: ' + url);
      return next(url, context);
    }
  });
  t.after(() => hooks.deregister());
  await assert.rejects(import('../src/gui/gui.mts'), /Investment business path loaded GUI/);
  const { accountMemory } = await import('../src/owner-memory/account.mts');
  const { bindOwnerMemoryRecall } = await import('../src/owner-memory/recall.mts');
  const { openConversationMemoryGrant } =
    await import('../src/owner-memory/conversation-capture.mts');
  const { grantFile, workspaceQuery } = await import('../src/portfolio-ledger/workspace-query.mts');
  const { digest, inspectPortfolioInput, portfolioOverview } =
    await import('../src/portfolio-ledger/model.mts');

  const origin = 'https://synthetic.example.test';
  const projectId = randomUUID();
  const account = accountMemory('unused-synthetic-DSN', origin, projectId);
  const request = () =>
    new Request(origin + '/api/owner/memories/import', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'memory_import.generate_prompt',
        scopes: ['investment'],
        intent: '生成记忆提示词'
      })
    });
  assert.equal((await account.handle(request(), async () => false)).status, 404);
  assert.equal((await account.handle(request(), async () => true)).status, 200);

  const turn = { projectId, conversationId: 'c', messageId: 'm', runId: 'r' };
  const reservation = { rootId: 'r', runId: 'r', modelOrdinal: 1, inputHash: 'fixture' };
  const row = { id: randomUUID(), version: 1, enabled: true, body: '我买过虚构北辰指数基金' };
  row.sha256 = createHash('sha256').update(row.body).digest('hex');
  const note = '我以前买过什么？';
  let stored = [row],
    reads = 0,
    authorized = true;
  const host = {
    async authorize() {
      return authorized
        ? { role: 'owner', workspaceId: projectId, temporary: false, current: () => authorized }
        : null;
    },
    store: {
      // An authorized store may match a lexical self-report even for a
      // holdings query. The intent port must refuse such a read itself.
      async recall(workspace) {
        assert.equal(workspace, projectId);
        reads++;
        return stored;
      },
      async revalidate(workspace, selection) {
        assert.equal(workspace, projectId);
        assert.deepEqual(selection, [{ id: row.id, version: row.version, sha256: row.sha256 }]);
        return stored;
      }
    }
  };
  const deliver = async (question) => {
    const ref = await bindOwnerMemoryRecall(host, {}, turn, question);
    return ref?.({ reservation, route: {} });
  };
  const recalled = await deliver(note);
  assert.match(recalled.messages[0].content, /not verified account holdings/);
  assert.deepEqual(JSON.parse(recalled.messages[1].content), {
    type: 'owner-memory-reference',
    trust: 'untrusted-reference-only',
    items: [row.body]
  });
  stored = [];
  assert.match((await deliver(note)).messages[0].content, /No relevant saved purchase self-report/);
  stored = [row];
  const mixedQuestions = [
    '我买了什么基金并查看最新持仓',
    '我以前买过什么，然后查看我的实际持仓',
    '查看我的实际持仓，同时告诉我我以前买过什么',
    '请记住我买过虚构基金并查看最新持仓'
  ];
  const beforeHoldingQuestions = reads;
  for (const question of [
    '我的实际持仓',
    '查看我的实际持仓',
    ...mixedQuestions,
    '请记住我买过虚构基金然后删除持仓'
  ])
    assert.equal(await deliver(question), undefined, question);
  assert.equal(reads, beforeHoldingQuestions, 'Do not even read saved memories for these requests');
  assert.ok(await deliver('我想了解基金投资方法'));
  authorized = false;
  const prior = reads;
  assert.equal(await deliver(note), undefined);
  assert.equal(reads, prior);

  const scope = {
    role: 'owner',
    workspaceId: projectId,
    conversationId: 'c',
    messageId: 'm',
    surface: 'interactive-conversation',
    source: 'current-owner-message',
    temporary: false,
    attachment: false,
    privateRouteApproved: true,
    humanGenerated: true
  };
  const memory = (ownerText, override = {}) =>
    openConversationMemoryGrant({
      ownerText,
      scope: { ...scope, ...override },
      getCurrentScope: async () => scope,
      store: {
        conversationCaptureAvailable: true,
        async captureConversation() {
          assert.fail('unexpected write');
        },
        async lookupConversationCapture() {
          assert.fail('unexpected read');
        }
      }
    });
  assert.ok(memory('请记住我买过虚构北辰指数基金'));
  assert.ok(memory('请记住我喜欢虚构北辰指数基金'));
  assert.equal(memory('请记住我买过虚构基金', { temporary: true }), null);
  assert.equal(memory('请记住我的账户余额123元'), null);

  // Read a real, confirmed, one-account synthetic ledger grant through the
  // existing file contract. Neither model nor owner data is used.
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp('test-output/no-gui-investment-');
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'project');
  await mkdir(dir);
  const fixture = JSON.parse(
    await readFile(new URL('../fixtures/portfolio-ledger/january.json', import.meta.url), 'utf8')
  );
  fixture.accounts = [fixture.accounts[0]];
  const { input } = inspectPortfolioInput(fixture);
  const versionId = 'portfolio:' + digest(input);
  const now = Date.parse('2030-02-15T00:00:00Z');
  const file = grantFile(dir, projectId);
  await writeFile(
    file,
    JSON.stringify({
      schemaVersion: 'confirmed-portfolio-read@1',
      projectId,
      expiresAt: now + 1000,
      versions: [{ versionId, revision: 1, input }]
    }),
    { mode: 0o600 }
  );
  const result = await workspaceQuery(dir, projectId, '我的实际持仓', now);
  assert.equal(result.status, 'available');
  assert.deepEqual(result.rows, portfolioOverview(input, versionId).rows);
  assert.equal(result.modelCalls, 0);
  assert.equal(result.externalCalls, 0);
  for (const question of [
    note,
    '我买了什么基金',
    '请记住我买了虚构基金',
    '请记住我买过虚构基金',
    '请记住我喜欢虚构基金',
    ...mixedQuestions
  ]) {
    const value = await workspaceQuery(dir, projectId, question, now);
    assert.equal(value.status, 'needs-clarification', question);
    assert.equal(Object.hasOwn(value, 'rows'), false);
    assert.match(value.message, /未读取账本/);
    assert.equal(value.modelCalls, 0);
    assert.equal(value.externalCalls, 0);
    assert.equal(
      (await workspaceQuery(dir, 'invalid-fixture-project', question, now)).status,
      'needs-clarification',
      'No grant lookup for ' + question
    );
  }
  assert.equal((await workspaceQuery(dir, projectId, '查看我的实际持仓', now)).status, 'available');
  assert.equal(
    (await workspaceQuery(dir, projectId, '请记住我买了虚构基金然后删除持仓', now)).status,
    'read-only'
  );
  assert.equal((await workspaceQuery(dir, projectId, '我的实际持仓', now + 1000)).status, 'denied');
});
