import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { startLocalGui } from '../src/gui-host/server.mts';
import {
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../src/providers/chat.mts';
import { createOwnerMemoryHandler } from '../src/owner-memory/http.mjs';
import { createOwnerMemoryStore } from '../src/owner-memory/pg.mts';
import { prepareGuiLiveConfig } from '../src/gui-host/live-config.mts';
import { createResearchProject } from '../src/research-project/project.mts';
import {
  OPENAI_RESPONSES_ENDPOINT,
  OPENAI_RESPONSES_MODEL
} from '../src/providers/openai-responses.mts';

test('owner-only GUI mounts memory management; PATCH and DELETE preserve the API receipt', async (t) => {
  const output = resolve('test-output');
  await mkdir(output, { recursive: true });
  const projectDir = await mkdtemp(resolve(output, 'owner-memory-gui-'));
  let gui, handle;
  t.after(async () => {
    await gui?.close();
    await rm(projectDir, { recursive: true, force: true });
  });
  const cookie = 'owner=fixture';
  const id = '00000000-0000-0000-0000-000000000001';
  const workspaceId = 'fictional-owner-workspace';
  const row = { id, body: 'Synthetic memory', enabled: true, version: 1 };
  let deleted = false;
  const store = {
    list: (scope) => {
      assert.equal(scope, workspaceId);
      return deleted ? [] : [{ ...row }];
    },
    create: (scope, body) => {
      assert.equal(scope, workspaceId);
      row.body = body;
      return row;
    },
    edit: (scope, key, version, patch) => {
      assert.equal(scope, workspaceId);
      assert.equal(key, id);
      if (version !== row.version) return null;
      Object.assign(row, patch, { version: version + 1 });
      return row;
    },
    remove: (scope, key, version) => {
      assert.equal(scope, workspaceId);
      assert.equal(key, id);
      if (version !== row.version) return false;
      deleted = true;
      return true;
    }
  };
  gui = await startLocalGui({
    projectDir,
    processRole: 'web',
    ownerMemoryManagement: {
      available: (req) => req.headers.cookie === cookie,
      handle: (request) => {
        handle ??= createOwnerMemoryHandler({
          trustedOrigin: gui.origin,
          resolveSession: async (candidate) =>
            candidate.headers.get('cookie') === cookie ? { role: 'owner', workspaceId } : null,
          store
        });
        return handle(request);
      }
    },
    env: { ETF_GUI_PROVIDER_KEY: 'synthetic-not-a-secret' },
    liveConfig: {
      gateway: {
        provider: OPENCODE_GO_OWNER_PROVIDER,
        endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
        model: 'glm-5.3-flash',
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      },
      limits: { model: 4 }
    },
    fetchImpl() {
      throw new Error('management must not call a model');
    }
  });
  const call = (path, options) => fetch(gui.origin + path, options);
  const memory = '/api/owner/memories';
  const headers = { cookie };
  const getCaps = async (h) =>
    (await (await call('/api/workspace', { headers: h })).json()).capabilities;
  assert.ok((await getCaps(headers)).includes('owner-memory'));
  assert.ok(!(await getCaps({})).includes('owner-memory'));
  assert.equal((await call(memory)).status, 404);
  const send = (method, payload, origin = gui.origin) =>
    call(memory + '/' + id, {
      method,
      headers: { ...headers, origin, 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
  assert.equal(
    (await send('PATCH', { version: 1, enabled: false }, 'http://localhost:4567')).status,
    403
  );
  const quoteHeavy = '"'.repeat(8192);
  const create = await call(memory, {
    method: 'POST',
    headers: { ...headers, origin: gui.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ body: quoteHeavy })
  });
  assert.equal(create.status, 201);
  assert.equal((await create.json()).body, quoteHeavy);
  const edited = await send('PATCH', { version: 1, body: '\\'.repeat(8192) });
  assert.equal(edited.status, 200);
  assert.equal((await edited.json()).body, '\\'.repeat(8192));
  assert.equal((await send('PATCH', { version: 2, body: 'a'.repeat(8193) })).status, 400);
  assert.equal((await send('PATCH', { version: 2, body: 'a'.repeat(50000) })).status, 413);
  const patch = await send('PATCH', { version: 2, enabled: false });
  assert.equal(patch.status, 200);
  assert.equal(patch.headers.get('cache-control'), 'private, no-store');
  assert.equal((await patch.json()).enabled, false);
  assert.equal((await send('PATCH', { version: 1, body: 'Conflict' })).status, 409);
  const deletion = await send('DELETE', { version: 3 });
  assert.equal(deletion.status, 204);
  assert.equal(await deletion.text(), '');
  assert.deepEqual(await (await call(memory, { headers })).json(), { memories: [] });
});

test('ordinary Owner questions can cite a manually saved purchase as self-reported memory, not account evidence', async (t) => {
  const output = resolve('test-output');
  await mkdir(output, { recursive: true });
  const projectDir = await mkdtemp(resolve(output, 'owner-memory-purchase-'));
  let gui, handle;
  t.after(async () => {
    await gui?.close();
    await rm(projectDir, { recursive: true, force: true });
  });
  const cookie = 'owner=fixture';
  const env = {
    ETF_GUI_PROVIDER_KEY: 'synthetic-key-only',
    ETF_OPENAI_API_KEY: 'synthetic-direct-key-only',
    ETF_GUI_CONCURRENT_ADMISSION: '1'
  };
  const liveConfig = {
    limits: { model: 4 },
    gateway: {
      provider: OPENCODE_GO_OWNER_PROVIDER,
      endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
      model: 'glm-5.3-flash',
      apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
    },
    openAIBackup: { profile: 'owner-gpt-6-1-terra@1', maxOutputTokens: 4096, maxAttempts: 24 }
  };
  const config = prepareGuiLiveConfig(liveConfig, env).config;
  const { projectId: workspaceId } = await createResearchProject({ directory: projectDir, config });
  const note = '我买了虚构的北辰指数基金。';
  const records = [];
  const db = {
    async query(sql, values) {
      const [workspace, id, body, vector, space, source, enabled] = values;
      if (sql.includes('INSERT INTO owner_memory_records')) {
        const row = {
          workspace,
          id,
          body,
          vector,
          space,
          source: JSON.parse(source),
          enabled,
          version: 1
        };
        records.push(row);
        return { rows: [row] };
      }
      if (sql.includes('id=ANY')) {
        assert.match(sql, /workspace_id=\$1/);
        assert.match(sql, /enabled IS TRUE/);
        return {
          rows: records.filter(
            (r) => r.workspace === workspace && id.includes(r.id) && r.enabled && r.space === body
          )
        };
      }
      if (sql.includes('embedding <=>')) {
        assert.match(sql, /workspace_id=\$1/);
        assert.match(sql, /enabled IS TRUE/);
        assert.match(sql, /<= 0\.25/);
        const rows = records.filter(
          (r) => r.workspace === workspace && r.enabled && r.vector === id && r.space === vector
        );
        return {
          rows: rows.map((r) => ({
            ...r,
            query_distance: 0,
            candidate_distances: rows.map(() => 0)
          }))
        };
      }
      assert.fail('Unexpected synthetic database query');
    }
  };
  const embedding = (text) => (text.includes('irrelevant') ? [0, 1] : [1, 0]);
  const store = createOwnerMemoryStore({
    db,
    dimensions: 2,
    embeddingSpace: 'fixture@1',
    embed: async (text, kind) => {
      assert.equal(kind, 'document');
      return embedding(text);
    },
    captureEmbedLocal: async (text, kind) => {
      assert.equal(kind, 'query');
      return embedding(text);
    }
  });
  let revoke = false,
    stale = false;
  const wires = [];
  gui = await startLocalGui({
    projectDir,
    env,
    liveConfig,
    processRole: 'web',
    ownerMemoryManagement: {
      available: (req) => req.headers.cookie === cookie,
      handle: (request) => {
        handle ??= createOwnerMemoryHandler({
          trustedOrigin: gui.origin,
          store,
          resolveSession: (req) =>
            req.headers.get('cookie') === cookie ? { role: 'owner', workspaceId } : null
        });
        return handle(request);
      }
    },
    ownerMemoryRecall: {
      store: {
        recall: (...args) => store.recall(...args),
        async revalidate(...args) {
          if (stale) records.find((r) => r.body === note).version++;
          return store.revalidate(...args);
        }
      },
      async authorize(req, turn) {
        return {
          workspaceId: req.headers.cookie === 'owner=foreign' ? 'another-workspace' : workspaceId,
          role: 'owner',
          temporary: false,
          current: (route) =>
            !revoke &&
            turn.projectId === workspaceId &&
            route.endpoint === OPENAI_RESPONSES_ENDPOINT
        };
      }
    },
    async fetchImpl(target, opts) {
      if (opts.method === 'HEAD') return new Response(null, { status: 503 });
      assert.equal(target.href, OPENAI_RESPONSES_ENDPOINT);
      const wire = JSON.parse(opts.body);
      wires.push(wire);
      const messages = wire.input;
      const prefix = messages.find((m) => m.content?.includes('owner-memory-reference JSON'));
      const item = messages.find((m) => m.content?.startsWith('{"type":"owner-memory-reference"'));
      // Fixed-model fixture: a user report is usable as a report, not as a
      // verified transaction. This does not claim a real model's accuracy.
      const allowed =
        prefix?.content.includes('self-reported') && prefix?.content.includes('not verified');
      const told = item && JSON.parse(item.content).items.includes(note);
      return Response.json({
        object: 'response',
        model: OPENAI_RESPONSES_MODEL,
        status: 'completed',
        output: [
          {
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [
              {
                type: 'output_text',
                text:
                  told && allowed
                    ? '你之前记录买了虚构的北辰指数基金；这不是已核验的交易记录。'
                    : '没有可用的已保存购买记忆。'
              }
            ]
          }
        ]
      });
    }
  });
  const call = (path, body, identity = cookie) =>
    fetch(gui.origin + path, {
      method: body ? 'POST' : 'GET',
      headers: { origin: gui.origin, cookie: identity, 'content-type': 'application/json' },
      ...(body && { body: JSON.stringify(body) })
    });
  const memory = '/api/owner/memories';
  const saved = await call(memory, { body: note, enabled: true });
  assert.equal(saved.status, 201);
  assert.equal((await saved.json()).body, note);
  assert.equal(
    (await call(memory, { body: 'disabled fictional asset', enabled: false })).status,
    201
  );
  assert.equal(
    (await call(memory, { body: 'irrelevant fictional asset', enabled: true })).status,
    201
  );
  await store.create('another-workspace', 'another account fictional asset');
  async function ask(question, identity = cookie) {
    const created = await call('/api/conversations', {}, identity);
    assert.equal(created.status, 201);
    const path = '/api/conversations/' + (await created.json()).id;
    const submitted = await call(path + '/messages', { messageId: 'ask', question }, identity);
    assert.equal(submitted.status, 202, await submitted.clone().text());
    for (let i = 0; i < 200; i++) {
      const turn = (await (await call(path, undefined, identity)).json()).messages[0];
      if (turn?.status === 'failed') assert.fail(JSON.stringify(turn));
      if (turn?.status === 'completed' && !turn.working)
        return (await call(path + '/messages/ask/body', undefined, identity)).text();
      await wait(15);
    }
    assert.fail('Ordinary Owner turn did not complete');
  }
  for (const question of [
    '我买了什么？',
    '还记得我先前购入的基金吗？',
    'What did I tell you I bought?'
  ]) {
    const answer = await ask(question);
    const wire = wires.at(-1);
    const memory = wire.input.find((m) =>
      m.content?.startsWith('{"type":"owner-memory-reference"')
    );
    assert.ok(memory, 'relevant self-reported entry reached the actual ordinary private route');
    assert.deepEqual(JSON.parse(memory.content).items, [note]);
    assert.doesNotMatch(
      JSON.stringify(wire),
      /disabled fictional|irrelevant fictional|another account fictional/
    );
    assert.match(answer, /之前记录买了虚构的北辰指数基金/);
    assert.match(answer, /不是已核验的交易记录/);
  }
  for (const [identity, state] of [
    ['owner=foreign', 'foreign'],
    [cookie, 'stale'],
    [cookie, 'revoked']
  ]) {
    stale = state === 'stale';
    revoke = state === 'revoked';
    assert.match(await ask('我买了什么？', identity), /没有可用的已保存购买记忆/);
    assert.doesNotMatch(JSON.stringify(wires.at(-1)), /北辰指数基金|another account fictional/);
  }
});
