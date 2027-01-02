import assert from 'node:assert/strict';
import test from 'node:test';
import { householdRetirementProgressPreview } from '../src/household/retirement-progress-preview.mts';
import { retirementProgressPanel } from '../src/gui/retirement-progress-panel.mts';

// Minimal event/element fixture; real browser and PostgreSQL qualification are separate.
class Element {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.textContent = '';
    this.value = '';
    this.isConnected = true;
    this.open = false;
  }
  setAttribute() {}
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.children = children;
  }
}
const text = (node) => node.textContent + node.children.map(text).join(' ');
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('manual preview displays two target amounts and discards a later result after cancellation', async () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: (tag) => new Element(tag) };
  let pending;
  let requests = 0;
  try {
    const panel = retirementProgressPanel((body) => {
      requests++;
      assert.equal(body.action, 'retirement-progress-preview');
      const answer = householdRetirementProgressPreview(body.input);
      return new Promise((resolve) => {
        pending = () => resolve(answer);
      });
    });
    panel.open = true;
    const [example, editor, run, cancel] = [2, 3, 4, 5].map((i) => panel.children[i]);
    example.onclick();
    assert.match(editor.value, /retirement-progress@1/);
    run.onclick();
    pending();
    await flush();
    assert.match(text(panel), /3333\.34 元/);
    assert.match(text(panel), /5555\.56 元/);
    assert.match(text(panel), /1555\.56 元/);
    run.onclick();
    cancel.onclick();
    pending();
    await flush();
    assert.equal(editor.value, '');
    assert.equal(panel.open, false);
    assert.doesNotMatch(text(panel), /3333\.34 元/);
    assert.equal(requests, 2);
  } finally {
    globalThis.document = previous;
  }
});

test('editing input discards a pending result and invalid input submits no request', async () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: (tag) => new Element(tag) };
  let pending,
    requests = 0;
  try {
    const panel = retirementProgressPanel((body) => {
      requests++;
      return new Promise((resolve) => {
        pending = () => resolve(householdRetirementProgressPreview(body.input));
      });
    });
    panel.open = true;
    const [example, editor, run] = [2, 3, 4].map((i) => panel.children[i]);
    example.onclick();
    run.onclick();
    editor.value = 'bad';
    editor.oninput();
    pending();
    await flush();
    assert.doesNotMatch(text(panel), /3333\.34 元/);
    run.onclick();
    await flush();
    assert.equal(requests, 1);
    assert.match(text(panel), /试算未完成/);
  } finally {
    globalThis.document = previous;
  }
});
