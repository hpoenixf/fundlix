import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { clarificationPanel } from '../src/gui/clarification.mts';

// Minimal element ports used by the real panel. No browser binary, server or model required.
class Element extends EventTarget {
  children = [];
  isConnected = true;
  hidden = false;
  constructor(tag) {
    super();
    this.tag = tag;
  }
  setAttribute(name, value) {
    this[name] = value;
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  click() {
    if (!this.disabled && !this.hidden) this.dispatchEvent(new Event('click'));
  }
}

test('clarification receipt and view recovery keep the original write separate', async (t) => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement: (tag) => new Element(tag) }
  });
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'document', before);
    else delete globalThis.document;
  });
  for (const outcome of [
    'ok',
    'read-unavailable',
    'post-unknown',
    'wrong-receipt',
    'changed-run',
    'changed-owner'
  ]) {
    await t.test(outcome, async () => {
      let writes = 0,
        reads = 0;
      const panel = clarificationPanel(
        { question: '哪项研究？', canAnswer: true, deadlineAt: 100 },
        async (text) => {
          writes++;
          if (outcome === 'post-unknown') throw Error('response lost');
          return Response.json({
            text: outcome === 'wrong-receipt' ? 'other' : text,
            receivedAt: 10
          });
        },
        async () => {
          reads++;
          if (outcome === 'read-unavailable' && reads === 1) throw Error('503');
          if (outcome === 'changed-run') throw Error('GUI_ORIGINAL_RUN_CHANGED');
          if (outcome === 'changed-owner') throw Error('OWNER_TIMELINE_WORKSPACE_CHANGED');
        }
      );
      const input = panel.children.find((node) => node.tag === 'label').children[0];
      const button = panel.children.find((node) => node.tag === 'button');
      const status = panel.children.find((node) => node.role === 'status');
      input.value = '合成产品';
      input.dispatchEvent(new Event('input'));
      button.click();
      button.click();
      await nextTurn();
      assert.equal(input.readOnly, true);
      if (outcome === 'read-unavailable') {
        assert.match(status.textContent, /已收到补充.*无需再次提交/);
        assert.equal(button.textContent, '刷新原任务状态');
        button.click();
        button.click();
        await nextTurn();
        assert.equal(status.textContent, '已收到补充。');
      } else if (outcome.startsWith('changed-')) {
        assert.match(status.textContent, /已收到补充.*原任务已变化/);
        assert.equal(button.hidden, true);
        button.click();
      } else if (outcome === 'post-unknown' || outcome === 'wrong-receipt') {
        assert.match(status.textContent, /未能读回结果/);
        assert.equal(button.disabled, true);
        assert.notEqual(button.textContent, '刷新原任务状态');
        button.click();
      } else assert.equal(status.textContent, '已收到补充。');
      await nextTurn();
      assert.equal(writes, 1);
      assert.equal(
        reads,
        outcome === 'read-unavailable'
          ? 2
          : outcome === 'post-unknown' || outcome === 'wrong-receipt'
            ? 0
            : 1
      );
    });
  }
});
