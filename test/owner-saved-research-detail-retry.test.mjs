import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';

test('a temporary saved-report read can be retried without rerunning research or losing the filter', async (t) => {
  const html = await readFile(new URL('../src/gui/saved-research.html', import.meta.url), 'utf8');
  const elements = new Map();
  class Element extends EventTarget {
    children = [];
    ownerDocument = doc;
    hidden = false;
    append(...nodes) {
      this.children.push(...nodes);
    }
    replaceChildren(...nodes) {
      this.children = nodes;
    }
    get childElementCount() {
      return this.children.length;
    }
    querySelectorAll() {
      return [];
    }
    focus() {}
    click() {
      if (!this.hidden) this.onclick?.();
    }
  }
  const doc = {
    getElementById: (id) => elements.get(id),
    createElement: () => new Element(),
    createTextNode: (text) => ({ text })
  };
  for (const [, tag, id] of html.matchAll(/(<[^>]+?\bid="([^"]+)"[^>]*>)/g)) {
    const element = new Element();
    element.hidden = /\shidden\b/.test(tag);
    elements.set(id, element);
  }
  const el = doc.getElementById;
  const page = new EventTarget();
  const hash = 'a'.repeat(64);
  const loc = { hash: '' };
  for (const [name, value] of Object.entries({ document: doc, window: page, location: loc })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (before) Object.defineProperty(globalThis, name, before);
      else delete globalThis[name];
    });
  }
  const calls = [];
  let result;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([options.method ?? 'GET', url]);
    if (!url.startsWith('/api/saved-research/'))
      return Response.json({ items: [], nextCursor: null });
    return result();
  });
  const original = (title) =>
    Response.json({
      title,
      citations: [],
      report: { text: '原报告', sha256: hash, revisionId: 'r1' }
    });
  const select = (id) => {
    loc.hash = '#' + id + '~' + hash;
    page.dispatchEvent(new Event('hashchange'));
  };
  await import('../src/gui/saved-research.mts');
  el('saved-query').value = '研究';
  el('saved-search').dispatchEvent(new Event('submit'));
  await nextTurn();
  const listCalls = calls.length;
  const status = el('saved-detail-status');
  for (const failure of [
    () => new Response(null, { status: 503 }),
    () => {
      throw TypeError('offline');
    },
    () => {
      let started = false;
      return new Response(
        new ReadableStream({
          pull(stream) {
            if (started) stream.error(new TypeError('connection lost while reading body'));
            else {
              started = true;
              stream.enqueue(new TextEncoder().encode('{"report":'));
            }
          }
        })
      );
    }
  ]) {
    result = failure;
    select('original');
    await nextTurn();
    assert.match(status.textContent, /暂时读不到原报告/);
    const retry = el('saved-detail-retry');
    assert.equal(retry.hidden, false);
    result = () => original('已交付的原报告');
    retry.click();
    retry.click();
    await nextTurn();
    assert.equal(el('saved-title').textContent, '已交付的原报告');
    assert.equal(el('saved-report').hidden, false);
    assert.equal(retry.hidden, true);
    assert.equal(el('saved-query').value, '研究');
    assert.equal(loc.hash, '#original~' + hash);
  }
  assert.deepEqual(
    calls.slice(listCalls),
    Array(6).fill(['GET', '/api/saved-research/original~' + hash])
  );
  for (const code of [401, 403, 404, 410]) {
    result = () => new Response(null, { status: code });
    select('closed');
    await nextTurn();
    assert.equal(el('saved-detail-retry').hidden, true);
    assert.match(
      status.textContent,
      code === 401 ? /登录/ : code === 410 ? /原始引用不可用/ : /无法打开/
    );
  }
  result = () => new Response('{"report":', { status: 200 });
  select('invalid-json');
  await nextTurn();
  assert.equal(el('saved-detail-retry').hidden, true);
  assert.match(status.textContent, /无法打开/);
  // An original read may settle after the person has already selected another report.
  let finish;
  result = () =>
    new Promise((done) => {
      finish = done;
    });
  select('slow');
  result = () => original('另一份报告');
  select('different');
  await nextTurn();
  finish(new Response(null, { status: 503 }));
  await nextTurn();
  assert.equal(el('saved-title').textContent, '另一份报告');
  assert.equal(el('saved-detail-retry').hidden, true);
  assert.ok(
    calls.every(([method, url]) => method === 'GET' && url.startsWith('/api/saved-research'))
  );
});
