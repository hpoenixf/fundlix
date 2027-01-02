import assert from 'node:assert/strict';
import test from 'node:test';
import { householdRetirementProgressPreview } from '../src/household/retirement-progress-preview.mts';
import { retirementProgressPanel } from '../src/gui/retirement-progress-panel.mts';
import {
  retirementProgressReview as preview,
  prepareRetirementProgressConfirmation as confirm,
  readRetirementProgressHistory as read,
  listRetirementProgressHistory as list
} from '../src/household/retirement-progress-history.mts';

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

function receiptFixture() {
  const records = [];
  const scope = 'a'.repeat(64);
  const allowed = () => true;
  const calls = [];
  const request = async (body) => {
    calls.push(body.action);
    if (body.action === 'retirement-progress-preview') return preview(body.input, scope);
    if (body.action === 'retirement-progress-confirm') {
      assert.equal(body.confirm, true);
      const result = confirm(body.input, scope, body.preview, records, allowed);
      if (!result.duplicate) records.push(result.record);
      return { persisted: true, ...result };
    }
    if (body.action === 'retirement-progress-history')
      return { versions: list(records, scope, allowed) };
    if (body.action === 'retirement-progress-read')
      return { persisted: true, record: read(records, scope, body.version, allowed) };
    throw Error('Unexpected request');
  };
  return { request, records, calls };
}

test('manual preview is explicitly confirmed once and original history is readable', async () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: (tag) => new Element(tag) };
  try {
    const f = receiptFixture();
    const panel = retirementProgressPanel(f.request);
    panel.open = true;
    const [sample, editor, calc, cancel, , , save, history, versions] = panel.children.slice(2);
    sample.onclick();
    assert.equal(save.disabled, true);
    calc.onclick();
    await flush();
    assert.match(text(panel), /3333\.34 元/);
    assert.equal(save.disabled, false);
    assert.deepEqual(f.calls, ['retirement-progress-preview']);
    save.onclick();
    save.onclick();
    await flush();
    assert.equal(f.records.length, 1);
    assert.match(text(panel), /已保存试算快照/);
    assert.equal(f.calls.filter((x) => x === 'retirement-progress-confirm').length, 1);
    history.onclick();
    await flush();
    assert.equal(versions.children.length, 1);
    versions.children[0].onclick();
    await flush();
    assert.match(text(panel), /原保存快照（未重新计算）/);
    assert.match(text(panel), /5555\.56 元/);
    cancel.onclick();
    assert.equal(editor.value, '');
    assert.equal(f.records.length, 1);
  } finally {
    globalThis.document = previous;
  }
});

test('lost confirmation response disables another confirmation until history is read', async () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: (tag) => new Element(tag) };
  try {
    const f = receiptFixture();
    let settle;
    const panel = retirementProgressPanel(async (body) => {
      const res = await f.request(body);
      if (body.action === 'retirement-progress-confirm')
        return new Promise((_, reject) => {
          settle = () => reject(Error('lost reply'));
        });
      return res;
    });
    panel.open = true;
    const [sample, editor, calc, cancel, , , save, history, versions] = panel.children.slice(2);
    sample.onclick();
    calc.onclick();
    await flush();
    save.onclick();
    await flush();
    assert.equal(f.records.length, 1);
    assert.equal(editor.disabled, true);
    assert.equal(cancel.disabled, true);
    cancel.onclick();
    save.onclick();
    assert.equal(panel.open, true);
    assert.equal(f.calls.filter((x) => x === 'retirement-progress-confirm').length, 1);
    settle();
    await flush();
    assert.match(text(panel), /保存结果未知/);
    assert.equal(save.disabled, true);
    calc.onclick();
    await flush();
    assert.equal(save.disabled, true);
    save.onclick();
    assert.equal(f.calls.filter((x) => x === 'retirement-progress-confirm').length, 1);
    history.onclick();
    await flush();
    assert.equal(versions.children.length, 1);
    versions.children[0].onclick();
    await flush();
    assert.match(text(panel), /原保存快照/);
    assert.equal(f.records.length, 1);
  } finally {
    globalThis.document = previous;
  }
});

test('visible explanation distinguishes total and additional budget without recalculating numbers', async () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: (tag) => new Element(tag) };
  try {
    const f = receiptFixture();
    const panel = retirementProgressPanel(f.request);
    panel.open = true;
    const [sample, editor, calc] = panel.children.slice(2);
    sample.onclick();
    calc.onclick();
    await flush();
    const visible = () =>
      panel.children[7].children
        .filter((e) => e.tagName !== 'details')
        .map(text)
        .join(' ');
    assert.match(visible(), /本期实际本金：180000\.00 元/);
    assert.match(visible(), /按计划本期应有：216000\.00 元/);
    assert.match(visible(), /实际存入与计划差：-36000\.00 元/);
    assert.match(visible(), /月度总存款上限（含原计划）/);
    assert.match(visible(), /月度总存款上限：4000\.00 元/);
    assert.match(visible(), /恢复原计划预算余量：666\.66 元（未超预算）/);
    assert.match(visible(), /达到养老需求预算余量：-1555\.56 元（超预算）/);
    const input = JSON.parse(editor.value);
    input.contributions.budget.kind = 'additional';
    editor.value = JSON.stringify(input);
    editor.oninput();
    calc.onclick();
    await flush();
    assert.match(visible(), /原计划之外可追加额/);
    assert.match(visible(), /月度总存款上限：7000\.00 元/);
    assert.match(visible(), /恢复原计划预算余量：3666\.66 元（未超预算）/);
    assert.match(visible(), /达到养老需求预算余量：1444\.44 元（未超预算）/);
    assert.equal(f.records.length, 0);
  } finally {
    globalThis.document = previous;
  }
});

for (const lose of [false, true]) {
  test(
    'fold during pending confirmation clears visible inputs; ' +
      (lose ? 'lost reply' : 'successful receipt') +
      ' stays recoverable',
    async () => {
      const previous = globalThis.document;
      globalThis.document = { createElement: (tag) => new Element(tag) };
      try {
        const f = receiptFixture();
        let settle;
        const panel = retirementProgressPanel(async (body) => {
          const res = await f.request(body);
          if (body.action === 'retirement-progress-confirm')
            return new Promise((resolve, reject) => {
              settle = () => (lose ? reject(Error('lost reply')) : resolve(res));
            });
          return res;
        });
        panel.open = true;
        const [sample, editor, calc, , notice, result, save, history, versions] =
          panel.children.slice(2);
        sample.onclick();
        calc.onclick();
        await flush();
        save.onclick();
        await flush();
        panel.open = false;
        panel.ontoggle();
        assert.equal(editor.value, '');
        assert.equal(result.children.length, 0);
        panel.open = true;
        panel.ontoggle();
        settle();
        await flush();
        assert.equal(editor.value, '');
        assert.equal(result.children.length, 0);
        assert.equal(save.disabled, true);
        assert.match(notice.textContent, lose ? /保存结果未知/ : /已保存试算快照/);
        assert.equal(f.records.length, 1);
        history.onclick();
        await flush();
        assert.equal(versions.children.length, 1);
        versions.children[0].onclick();
        await flush();
        assert.match(notice.textContent, /原保存快照/);
        assert.equal(f.records.length, 1);
      } finally {
        globalThis.document = previous;
      }
    }
  );
}
