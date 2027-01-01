import test from 'node:test';
import assert from 'node:assert/strict';
import { launchOwnerWorkspacePreview } from '../scripts/acceptance/preview-owner-workspace.mjs';

const driver = process.env.GUI_MEMORY_PUPPETEER;
for (const width of [390, 1280]) {
  test('owner import in the real Workspace at ' + width + 'px', { skip: !driver }, async (t) => {
    const { launch } = await import(driver);
    const durable = width === 1280;
    const app = await launchOwnerWorkspacePreview(0, {
      memoryOnly: true,
      memoryImportReceipts: durable
    });
    t.after(() => app.close());
    const browser = await launch({
      executablePath: process.env.GUI_MEMORY_CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    t.after(() => browser.close());
    await browser
      .defaultBrowserContext()
      .overridePermissions(app.origin, ['clipboard-read', 'clipboard-write']);
    const page = await browser.newPage();
    await page.setViewport({ width, height: 840 });
    page.setDefaultTimeout(6000);
    const errors = [],
      requests = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (new URL(req.url()).origin !== app.origin) return void req.abort();
      if (req.url().endsWith('/api/owner/memories/import'))
        requests.push(JSON.parse(req.postData()));
      void req.continue();
    });
    const widget = (name) => '[data-import="' + name + '"]';
    const row = '[data-memory="list"] li';
    const status = '[data-memory="status"]';
    const wait = (sel) => page.waitForSelector(sel, { visible: true });
    const text = (sel) => page.$eval(sel, (el) => el.innerText);
    const value = (sel) => page.$eval(sel, (el) => el.value);
    const count = (sel) => page.$$eval(sel, (els) => els.length);
    const waitText = (sel, needle) =>
      page.waitForFunction(
        (s, v) => document.querySelector(s)?.textContent.includes(v),
        {},
        sel,
        needle
      );
    const fill = async (sel, input) => {
      await wait(sel);
      await page.$eval(
        sel,
        (el, v) => {
          el.value = v;
          el.dispatchEvent(new Event('input', { bubbles: true }));
        },
        input
      );
    };
    const visible = (sel) => page.$eval(sel, (el) => Boolean(el.getClientRects().length));
    const undo = widget('undo') + ' button:first-of-type';
    const lookup = widget('undo') + ' button:nth-of-type(2)';
    const receiptBatch = widget('receipt-batch');
    const receiptResult = widget('receipt-result');
    const readback = durable ? '原确认回执：已保存' : '此工作区尚不可核对持久回执';
    async function open() {
      await page.waitForSelector('#owner-memory-link:not([hidden])');
      if (!(await visible('#owner-memory-link'))) await page.click('#office-personal-toggle');
      await wait('#owner-memory-link');
      await page.click('#owner-memory-link');
      await wait(widget('launch'));
    }
    async function checkReceipt(batch, expectation) {
      await page.click(widget('receipt-query'));
      await waitText(receiptResult, expectation);
      assert.deepEqual(requests.at(-1), { action: 'memory_import.receipt', batch });
    }
    const assertNoDraft = async () => {
      assert.equal(await value(widget('paste')), '');
      assert.equal(await value(widget('prompt')), '');
      assert.equal(await value(widget('intent')), '');
      assert.equal(await count(widget('cards') + ' fieldset'), 0);
      assert.equal(await visible(widget('save')), false);
      assert.equal(await visible(widget('prompt-card')), false);
    };
    const assertNoOverflow = () =>
      page.$eval('#reading-pane', (el) => el.scrollWidth <= el.clientWidth + 1);
    await page.goto(app.origin + '/preview/sign-in');
    await open();
    assert.equal(await count(row), 2);
    assert.equal(await text(widget('launch')), '导入记忆');
    await page.click(widget('launch'));
    assert.equal(await text(widget('send')), '生成提取提示词');
    assert.match(await value(widget('intent')), /提取提示词/);
    assert.equal(requests.length, 0);
    await fill(widget('intent'), '请生成迁移请求');
    await page.click(widget('send'));
    await wait(widget('copy'));
    // Chrome's real clipboard requires focus. Do not grant additional browser
    // permissions or replace navigator.clipboard with a synthetic implementation.
    await page.bringToFront();
    await page.waitForFunction(
      (selector) => document.hasFocus() && !document.querySelector(selector)?.matches(':disabled'),
      {},
      widget('copy')
    );
    assert.equal(await page.evaluate(() => document.hasFocus()), true);
    const expectedPrompt = await value(widget('prompt'));
    assert.ok(expectedPrompt.length > 0);
    const copied = '已复制提示词',
      manual = '请手动复制已选中的提示词。';
    await page.click(widget('copy'));
    try {
      await page.waitForFunction(
        (selector, written, selected) =>
          [written, selected].includes(document.querySelector(selector)?.textContent),
        {},
        widget('result'),
        copied,
        manual
      );
    } catch (error) {
      const observed = await text(widget('result'));
      throw new Error('Copy did not report a terminal result: ' + observed, { cause: error });
    }
    const copyOutcome = await text(widget('result'));
    if (copyOutcome === manual) {
      // A real browser denial must leave the entire original prompt selected
      // for native manual copy. Verify the selection and the actual copy, not
      // merely the presence of a fallback message.
      const selection = await page.$eval(widget('prompt'), (el) => ({
        from: el.selectionStart,
        to: el.selectionEnd,
        active: document.activeElement === el
      }));
      assert.deepEqual(selection, { from: 0, to: expectedPrompt.length, active: true });
      await page.keyboard.down('Control');
      await page.keyboard.press('c');
      await page.keyboard.up('Control');
    } else assert.equal(copyOutcome, copied);
    assert.ok(
      (await page.evaluate(() => navigator.clipboard.readText())) === expectedPrompt,
      'Real clipboard did not contain the exact synthetic prompt'
    );
    t.diagnostic(
      copyOutcome === copied
        ? 'clipboard automatic copy verified'
        : 'clipboard manual fallback and native copy verified'
    );
    assert.deepEqual(requests[0], {
      action: 'memory_import.generate_prompt',
      intent: '请生成迁移请求',
      scopes: ['investment', 'communication']
    });
    await page.select(widget('source'), 'Claude');
    await fill(widget('paste'), '答复先给结论。\n推断：整体保守\n密码 ABCDEF\n长期关注指数基金');
    await page.click(widget('preview'));
    await wait(widget('save'));
    assert.equal(requests[1].assistant, 'Claude');
    assert.doesNotMatch(requests[1].paste, /ABCDEF/);
    assert.equal(await count(row), 2);
    assert.match(await text(widget('result')), /尚未保存/);
    assert.equal(await count(widget('cards') + ' input'), 2);
    assert.equal(await assertNoOverflow(), true);
    await fill(widget('cards') + ' textarea', '答复先给结论，再举例');
    assert.equal(await visible(widget('save')), false);
    await page.click(widget('preview'));
    await wait(widget('save'));
    await page.$eval(widget('cards') + ' input:last-of-type', (el) => {
      [...el.closest('[data-import="cards"]').querySelectorAll('input')].at(-1).click();
    });
    const firstBatch = await value(receiptBatch);
    assert.match(firstBatch, /^[a-f0-9-]{36}$/);
    await page.click(widget('save'));
    await wait(undo);
    await wait(receiptBatch);
    assert.equal(await value(receiptBatch), firstBatch);
    assert.equal(requests[3].batch, firstBatch);
    assert.deepEqual(requests[3].selected, [0]);
    await waitText(status, firstBatch);
    assert.match(await text(status), /已保存 1 条，仍需确认 1 条，未保存 0 条，已跳过 1 条/);
    assert.doesNotMatch(await text(status), /指数基金|整体保守/);
    await assertNoDraft();
    assert.equal(await assertNoOverflow(), true);
    await checkReceipt(firstBatch, readback);
    assert.equal(await count(row), 3);
    await page.reload();
    await open();
    assert.equal(await count(row), 3);
    assert.match(await text(row), /答复先给结论，再举例/);
    await page.click(lookup);
    await waitText(receiptResult, readback);
    assert.deepEqual(requests.at(-1), { action: 'memory_import.receipt', batch: firstBatch });
    assert.equal(await count(row), 3);
    page.once('dialog', (dialog) => void dialog.accept());
    await page.click(undo);
    await waitText(status, '已撤销 1 条');
    assert.equal(await count(row), 2);
    await wait(widget('launch'));
    await page.click(widget('launch'));
    await page.click(widget('send'));
    await wait(widget('paste'));
    await fill(widget('paste'), '答复优先使用简洁中文');
    await page.click(widget('preview'));
    await wait(widget('save'));
    const zeroBatch = await value(receiptBatch);
    assert.notEqual(zeroBatch, firstBatch);
    await checkReceipt(zeroBatch, durable ? '原回执未知' : readback);
    // Fail the fixture's store only after preview, so confirmation has a valid
    // selected item but no saved row. No real DB or model is contacted.
    app.setMemoryUnavailable(true);
    await page.click(widget('save'));
    await waitText(status, '已保存 0 条');
    app.setMemoryUnavailable(false);
    assert.match(await text(status), /未保存 1 条/);
    assert.match(await text(status), new RegExp(zeroBatch));
    await wait(receiptBatch);
    assert.equal(await value(receiptBatch), zeroBatch);
    assert.equal(await count(row), 2);
    assert.equal(await count(widget('undo') + ' button'), 0);
    await assertNoDraft();
    assert.equal(await assertNoOverflow(), true);
    await checkReceipt(zeroBatch, durable ? '原确认回执：已保存 0 条' : readback);
    if (durable) assert.match(await text(receiptResult), /未核实保存 1 条/);
    assert.equal(await count(row), 2);
    await page.reload();
    await open();
    await page.click(widget('launch'));
    await fill(receiptBatch, zeroBatch);
    await checkReceipt(zeroBatch, durable ? '原确认回执：已保存 0 条' : readback);
    assert.equal(await count(row), 2);
    await page.click(widget('send'));
    await wait(widget('paste'));
    await fill(
      widget('paste'),
      [
        '**推断**',
        '### 投资',
        '- 整体偏保守',
        '**明确**',
        '- 仅这笔备用金适合激进投资',
        '- 仅这笔备用金偏稳健',
        '- 原话日期 2026年12月：备用金明年9月到期（原话时间 2027-01）'
      ].join('\n')
    );
    await page.click(widget('preview'));
    await waitText(widget('result'), '已生成 4 项，尚未保存');
    assert.deepEqual(
      await page.$$eval(widget('cards') + ' legend', (els) => els.map((el) => el.textContent)),
      Array(4).fill('需要确认')
    );
    assert.equal(await count(widget('cards') + ' input'), 0);
    assert.equal(await visible(widget('save')), false);
    assert.equal(await count(row), 2);
    assert.equal(requests.filter((r) => r.action === 'memory_import.confirm').length, 2);
    assert.deepEqual(errors, []);
  });
}
