import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { startLocalGui } from '../src/gui-host/server.mts';
import { readTurnIndex } from '../src/conversation/turn-index.mts';
import { createConversation } from '../src/conversation/service.mts';
import { hasBrowser, openSystemChrome } from './fixtures/system-chrome.mjs';

const gui = await readFile(new URL('../dist/browser/gui.mjs', import.meta.url), 'utf8');
test('three failed reads pause; manual and online recovery coalesce and never retry an old selection', async () => {
  const state = {
    detail: { messages: [{ working: true }] },
    conversation: 'first',
    selection: 1,
    failures: 0,
    pollRecovery: 'idle'
  };
  let timer,
    reads = 0,
    complete;
  const context = {
    state,
    controls() {},
    clearTimeout() {
      timer = undefined;
    },
    setTimeout(fn) {
      timer = fn;
    },
    async refresh() {
      ++reads;
      if (reads <= 3) throw Error('offline');
      await new Promise((_, reject) => {
        complete = reject;
      });
    }
  };
  const start = gui.indexOf('function scheduleRefresh()');
  const end = gui.indexOf('async function refresh(', start);
  assert.ok(start >= 0 && end > start, 'isolate polling without compiling the rest of the GUI');
  runInNewContext(gui.slice(start, end), context);
  context.scheduleRefresh();
  for (let n = 0; n < 3; n++) {
    assert.equal(typeof timer, 'function');
    const run = timer;
    timer = undefined;
    run();
    await delay(0);
  }
  assert.equal(reads, 3);
  assert.equal(timer, undefined);
  assert.equal(state.pollRecovery, 'paused');
  const wait = context.retryPausedPoll();
  await context.retryPausedPoll();
  assert.equal(reads, 4);
  assert.equal(state.pollRecovery, 'retrying');
  complete(Error('offline'));
  await wait;
  assert.equal(state.pollRecovery, 'paused');
  assert.equal(timer, undefined);
  const stale = context.retryPausedPoll();
  state.selection++;
  state.conversation = 'second';
  state.pollRecovery = 'idle';
  state.failures = 0;
  complete(Error('old read failed'));
  await stale;
  assert.equal(state.pollRecovery, 'idle');
  assert.equal(state.failures, 0);
  assert.equal(timer, undefined);
  await context.retryPausedPoll();
  assert.equal(reads, 5);
});

test('a newer successful read cannot inherit the failure count of an older poll', async () => {
  let timer;
  const requests = [];
  const state = {
    conversation: 'same',
    selection: 1,
    refreshSequence: 0,
    appliedRefresh: 0,
    detail: { messages: [{ id: 'original', working: true }] },
    failures: 2,
    pollRecovery: 'idle',
    stopping: new Map(),
    progress: new Map()
  };
  const context = {
    state,
    activeWorkspace: () => ({ conversations: [] }),
    setTimeout(fn) {
      return (timer = fn);
    },
    clearTimeout() {
      timer = undefined;
    },
    controls() {},
    render() {},
    api(_path, body) {
      assert.equal(body, undefined);
      return new Promise((resolve, reject) => requests.push({ resolve, reject }));
    }
  };
  runInNewContext(
    gui.slice(gui.indexOf('function scheduleRefresh()'), gui.indexOf('function conversationHash(')),
    context
  );
  context.scheduleRefresh();
  timer();
  const newer = context.refresh();
  assert.equal(requests.length, 2);
  // Both reads settle in one turn: the old refresh rejects, the new one updates the page,
  // then the old poll's outer catch runs. It must not debit the new poll's retry budget.
  requests[0].reject(Error('stale response'));
  requests[1].resolve({ id: 'same', messages: [{ id: 'original', working: false }] });
  await newer;
  await delay(0);
  assert.equal(state.pollRecovery, 'idle');
  assert.equal(state.failures, 0);
  assert.equal(state.appliedRefresh, 2);
  assert.equal(timer, undefined);
});

test('a scoped clarification read verifies its expanded older turn without replacing the current window', async (t) => {
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/clarification-page-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const scope = { directory, projectId: 'p', conversationId: 'c' };
  await mkdir(resolve(directory, 'messages'));
  await writeFile(
    resolve(directory, 'conversation.json'),
    JSON.stringify({
      schemaVersion: 'research-conversation@1',
      projectId: 'p',
      conversationId: 'c'
    })
  );
  const turns = Array.from({ length: 72 }, (_, i) => ({
    id: 't' + i,
    runId: 'r' + i,
    status: 'active'
  }));
  for (const [i, turn] of turns.entries()) {
    const path = resolve(directory, 'messages', turn.id + '.json');
    await writeFile(path, '{}');
    await utimes(path, 1000 + i, 1000 + i);
  }
  const target = turns[5];
  const original = { scope: 'owner-a', messageId: target.id, runId: target.runId };
  const state = {
    conversation: 'c',
    selection: 1,
    refreshSequence: 0,
    appliedRefresh: 0,
    pinnedTurnReads: new WeakMap(),
    workspace: { usageScope: 'owner-a', turnPagination: true },
    detail: { id: 'c', messages: [...turns] }
  };
  const turnHistory = { anchor: 't70', before: 't0', opened: true };
  const reads = [];
  let changed = false;
  const context = {
    state,
    turnHistory,
    activeWorkspace: () => state.workspace,
    render() {},
    scheduleRefresh() {},
    async api(path, body, timeout, owner) {
      assert.equal(body, undefined);
      assert.equal(owner, 'owner-a');
      const url = new URL(path, 'https://example.test');
      assert.equal(url.pathname, '/api/conversations/c');
      reads.push(url.search);
      const through = url.searchParams.get('through');
      const page = await readTurnIndex(scope, {
        limit: Number(url.searchParams.get('turns')),
        through: through && through + '.json'
      });
      return {
        id: 'c',
        messages: page.newestFirst.reverse().map(({ name }) => {
          const turn = turns.find((row) => name === row.id + '.json');
          return { ...turn, runId: changed ? 'different-run' : turn.runId, status: 'completed' };
        })
      };
    }
  };
  const start = gui.indexOf('async function refresh(', gui.indexOf('function scheduleRefresh()'));
  runInNewContext(gui.slice(start, gui.indexOf('function conversationHash(', start)), context);
  await context.refresh(original);
  assert.deepEqual(reads, ['?turns=50&through=t5']);
  assert.deepEqual(
    state.detail.messages.map((m) => m.id),
    turns.map((m) => m.id)
  );
  assert.equal(state.detail.messages[5].status, 'completed');
  assert.equal(state.detail.messages[4], turns[4]);
  assert.equal(state.detail.messages[71], turns[71]);
  assert.deepEqual(turnHistory, { anchor: 't70', before: 't0', opened: true });
  changed = true;
  await assert.rejects(context.refresh(original), /GUI_ORIGINAL_RUN_CHANGED/);
  assert.equal(state.detail.messages[5].runId, target.runId);
  state.workspace.usageScope = 'owner-b';
  await assert.rejects(context.refresh(original), /GUI_ORIGINAL_RUN_CHANGED/);
  assert.equal(reads.length, 2, 'changed owner must not issue another GET');
});

test(
  'installed Chrome reconnects a paused conversation by reading it once without resending the turn',
  {
    skip: hasBrowser ? false : 'System Chrome and matching ChromeDriver are not available',
    timeout: 40_000
  },
  async (t) => {
    await mkdir('test-output', { recursive: true });
    const projectDir = await mkdtemp(resolve('test-output/gui-reconnect-'));
    const app = await startLocalGui({
      projectDir,
      env: {},
      fetchImpl() {
        assert.fail('No provider request is permitted');
      }
    });
    t.after(async () => {
      await app.close();
      await rm(projectDir, { recursive: true, force: true });
    });
    const workspace = await (await fetch(app.origin + '/api/workspace')).json();
    assert.equal(workspace.mode, 'offline-demo');
    const id = 'synthetic-reconnect';
    await createConversation({ projectDir, conversationId: id });
    const { command, js, until } = await openSystemChrome(t);
    // Only the working-turn response is synthetic. Network disconnection and the online notification
    // use Chrome's network emulator and the application performs its normal fetch on restoration.
    const setup = `const nativeFetch=window.fetch.bind(window);window.receipt={gets:0,writes:0,done:false};
    window.fetch=async function(input, options){
      const path=new URL(input,location.href).pathname;
      const method=options?.method??'GET';
      if(method!=='GET'){window.receipt.writes++;throw Error('unexpected write');}
      if(path!=='/api/conversations/synthetic-reconnect')return nativeFetch(input,options);
      window.receipt.gets++;
      const response=await nativeFetch(input,options);
      if(!response.ok)return response;
      const data=await response.json(); const done=window.receipt.done;
      data.messages=[{id:'turn-a',phase:null,working:!done,status:done?'completed':'active',question:'保留原消息',...(done?{output:{answer:'已读回原任务'}}:{})}];
      return new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
    }`;
    const cdp = (cmd, params) => command('/goog/cdp/execute', { cmd, params });
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: setup });
    await command('/url', { url: app.origin + '/#' + id });
    await until("return document.querySelector('#transcript').textContent.includes('保留原消息')");
    const network = (offline) =>
      cdp('Network.emulateNetworkConditions', {
        offline,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1
      });
    await cdp('Network.enable', {});
    await network(true);
    await until(
      "return !document.querySelector('#conversation-state').hidden && !document.querySelector('#conversation-retry').hidden && document.querySelector('#conversation-retry').textContent==='重新查询状态'"
    );
    const paused = await js('return receipt.gets');
    assert.equal(
      await js("return document.querySelector('#transcript').textContent.includes('保留原消息')"),
      true
    );
    await delay(650);
    assert.equal(await js('return receipt.gets'), paused);
    await js("document.querySelector('#conversation-retry').click()");
    await until("return !document.querySelector('#conversation-retry').disabled");
    assert.equal(await js('return receipt.gets'), paused + 1);
    await js('receipt.done=true');
    await network(false);
    await until(
      "return document.querySelector('#transcript').textContent.includes('已读回原任务') && document.querySelector('#conversation-state').hidden"
    );
    await delay(650);
    assert.deepEqual(await js('return [receipt.gets,receipt.writes,location.hash]'), [
      paused + 2,
      0,
      '#' + id
    ]);
  }
);
test('a full reconnect and the original-turn read settle independently in both orders', async () => {
  for (const mode of [
    'pinned-first',
    'full-first',
    'full-fails',
    'run-changed',
    'left',
    'older-page',
    'newer-full'
  ]) {
    const row = { id: 'turn', runId: 'original', status: 'active' };
    const pinnedRow = { ...row, status: 'confirmed' };
    const other = { id: 'other', runId: 'other', status: 'completed' };
    const state = {
      workspace: { usageScope: 'owner', turnPagination: true, conversations: [] },
      conversation: 'chat',
      selection: 1,
      pollRecovery: 'paused',
      failures: 3,
      refreshSequence: 0,
      appliedRefresh: 0,
      pinnedTurnReads: new WeakMap(),
      detail: { id: 'chat', messages: [row] },
      stopping: new Map(),
      progress: new Map()
    };
    const requests = [];
    const context = {
      state,
      turnHistory: {},
      activeWorkspace: () => state.workspace,
      controls() {},
      render() {},
      clearTimeout() {},
      setTimeout() {
        assert.fail('these turns do not need another poll');
      },
      api(path, body) {
        assert.equal(body, undefined);
        return new Promise((resolve, reject) => requests.push({ path, resolve, reject }));
      }
    };
    runInNewContext(
      gui.slice(
        gui.indexOf('function scheduleRefresh()'),
        gui.indexOf('function conversationHash(')
      ),
      context
    );
    const original = { scope: 'owner', messageId: 'turn', runId: 'original' };
    const olderPage = mode === 'older-page';
    const pinnedStarts = olderPage || mode === 'newer-full';
    const pending = pinnedStarts ? context.refresh(original) : context.retryPausedPoll();
    const second = pinnedStarts ? context.retryPausedPoll() : context.refresh(original);
    await context.retryPausedPoll();
    assert.equal(requests.length, 2, 'online/manual reconnect must coalesce');
    const partial = requests.find((r) => r.path.endsWith('through=turn'));
    const full = requests.find((r) => !r.path.includes('through='));
    const pinned = pinnedStarts ? pending : second;
    const reconnect = pinnedStarts ? second : pending;
    const answer = (request, messages) => request.resolve({ id: 'chat', messages });
    if (mode === 'pinned-first' || mode === 'full-fails') {
      answer(partial, [pinnedRow]);
      await pinned;
      assert.equal(state.pollRecovery, 'retrying');
      assert.equal(state.failures, 3);
      if (mode === 'full-fails') {
        full.reject(Error('full read offline'));
        await reconnect;
        assert.equal(state.pollRecovery, 'paused');
        continue;
      }
      answer(full, [{ ...row }, other]);
      await reconnect;
    } else {
      const fullRow = mode === 'run-changed' ? { ...row, runId: 'different' } : { ...row };
      answer(full, olderPage ? [other] : [fullRow, other]);
      await reconnect;
      if (mode === 'left') {
        state.selection++;
        state.workspace.usageScope = 'another-owner';
      }
      answer(partial, [pinnedRow]);
      if (mode === 'run-changed' || mode === 'left') {
        await assert.rejects(pinned, /GUI_ORIGINAL_RUN_CHANGED/);
        assert.equal(state.detail.messages[0], fullRow);
        continue;
      }
      await pinned;
      if (mode === 'newer-full') {
        assert.equal(
          state.detail.messages[0],
          fullRow,
          'an older scoped answer cannot replace a newer full read of the same row'
        );
        assert.equal(state.pollRecovery, 'idle');
        continue;
      }
    }
    assert.equal(state.pollRecovery, 'idle', mode);
    assert.equal(state.failures, 0, mode);
    assert.equal(
      state.detail.messages.find((m) => m.id === 'turn'),
      pinnedRow,
      mode
    );
    assert.equal(
      state.detail.messages.find((m) => m.id === 'other'),
      other
    );
    const latest = context.refresh();
    const final = { ...row, status: 'completed' };
    answer(requests.at(-1), [final, other]);
    await latest;
    assert.equal(
      state.detail.messages[0],
      final,
      'a future full read must not be pinned to an old row'
    );
  }
});
