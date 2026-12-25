import assert from 'node:assert/strict';
import test from 'node:test';
import { launchOwnerWorkspacePreview } from '../scripts/acceptance/preview-owner-workspace.mjs';

// One ordinary household's journey. The loopback preview owns all disposable
// records and deliberately rejects external model calls. This verifies browser
// behavior, not a live financial source, model answer or hosted account.
test(
  'family office first-use journey: start with a household question, keep a preference and a paused follow-up across sign-in',
  { skip: !process.env.GUI_OWNER_PREVIEW_PUPPETEER, timeout: 60000 },
  async (t) => {
    const { launch } = await import(process.env.GUI_OWNER_PREVIEW_PUPPETEER);
    const app = await launchOwnerWorkspacePreview(0, { firstUse: true });
    t.after(() => app.close());
    const browser = await launch({
      executablePath: process.env.GUI_OWNER_PREVIEW_CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    t.after(() => browser.close());
    const context = await browser.createBrowserContext();
    // browser.close() also closes this disposable context.
    const page = await context.newPage();
    const unexpected = [],
      faults = [],
      writes = [];
    page.setDefaultTimeout(8000);
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    page.on('pageerror', (error) => faults.push(error.message));
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const url = new URL(request.url());
      // Embedded data images and about:blank do not access the network.
      if (url.protocol === 'data:' || url.href === 'about:blank') return request.continue();
      if (url.origin !== app.origin) {
        unexpected.push(url.protocol + (url.origin === 'null' ? '' : url.origin));
        return request.abort();
      }
      if (request.method() === 'POST') {
        writes.push(url.pathname);
      }
      return request.continue();
    });
    const waitText = (selector, needle) =>
      page.waitForFunction(
        (target, text) => document.querySelector(target)?.textContent.includes(text),
        {},
        selector,
        needle
      );
    const fit = async () =>
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        'the user can operate the phone layout without horizontal scrolling'
      );
    const login = async () => {
      await page.goto(app.origin + '/account/login');
      await page.waitForSelector('#login button', { visible: true });
      await page.type('#email', app.signIn.email);
      await page.type('#password', app.signIn.password);
      await page.click('#login button');
      await page.waitForSelector('#office-personal-toggle', { visible: true });
    };
    const memory = async () => {
      await page.click('#office-personal-toggle');
      await page.click('#owner-memory-link');
      await page.waitForSelector('[data-memory="add"]');
    };
    const schedule = async () => {
      await page.click('#office-personal-toggle');
      await page.click('#schedule-management-link');
      await page.waitForSelector('#schedule-management-pane');
    };
    assert.equal((await fetch(app.origin + '/api/workspace')).status, 403);
    await login();
    await fit();
    const example = '#question-examples button';
    await page.waitForSelector(example, { visible: true });
    const label = await page.$eval(example + ' span', (node) => node.textContent);
    assert.ok(label?.trim(), 'an available suggested question has a readable label');
    const beforeExample = writes.length;
    await page.click(example);
    await page.waitForFunction(
      (text) => document.querySelector('#question').value === text,
      {},
      label
    );
    assert.equal(writes.length, beforeExample, 'choosing a suggested task never submits it');
    // Replace the unsent draft, save one non-sensitive preference using the
    // real management UI, then read the same record after changing sections.
    await page.$eval('#question', (field) => {
      field.value = '';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const preference = '合成验收：家庭现金流先给结论，再说明假设';
    await memory();
    await page.click('[data-memory="add"]');
    await page.type('#owner-memory-body', preference);
    await page.click('[data-memory="save"]');
    await waitText('[data-memory="list"]', preference);
    await fit();

    await schedule();
    const beforeConfirm = writes.length;
    await page.click('#schedule-management-pane .workspace-page-primary');
    const question = '合成验收：提醒我检查家庭应急金';
    await page.waitForSelector('#daily-question', { visible: true });
    await page.type('#daily-question', question);
    await page.$eval('#daily-time', (field) => {
      field.value = '09:00';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // This local preview intentionally has no model compiler. The explicit
    // original-text path is the real manual confirmation control. The native
    // PostgreSQL browser qualification separately exercises intent and compiler receipts.
    await page.click('#daily-use-original');
    await page.waitForFunction(() => !document.getElementById('daily-save').disabled);
    assert.equal(await page.$eval('#daily-question', (field) => field.value), question);
    assert.equal(await page.$eval('#daily-time', (field) => field.value), '09:00');
    assert.equal(writes.length, beforeConfirm, 'the draft alone must not create a task');
    if (await page.$eval('#daily-enabled', (field) => field.checked))
      await page.click('#daily-enabled');
    assert.equal(await page.$eval('#daily-email-choice', (node) => node.hidden), true);
    await page.click('#daily-save');
    await waitText('#schedule-action-notice', '定时任务已保存');
    await waitText('#schedule-management-pane', question);
    await waitText('#schedule-management-pane', '已暂停');
    await fit();

    // A new authenticated browser session reads the same managed records. A
    // separate anonymous context must not be able to read the Workspace.
    await page.goto(app.origin + '/account/login');
    await page.waitForSelector('#logout', { visible: true });
    await page.click('#logout');
    await page.waitForSelector('#login button', { visible: true });
    assert.equal(await page.evaluate(async () => (await fetch('/api/workspace')).status), 403);
    await login();
    await memory();
    await waitText('[data-memory="list"]', preference);
    app.setMemoryUnavailable(true);
    await page.click('[data-memory="refresh"]');
    await waitText('#owner-memory-page [role="status"]', '暂时读不到');
    assert.match(await page.$eval('[data-memory="list"]', (node) => node.textContent), /合成验收/);
    app.setMemoryUnavailable(false);
    await page.click('[data-memory="refresh"]');
    await waitText('#owner-memory-page [role="status"]', '共 1 条');
    // Clean only the exact disposable preference; the preview close removes
    // the paused synthetic schedule and temporary project. No Worker or mail.
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('::-p-aria(删除)').click();
    await waitText('#owner-memory-page [role="status"]', '已删除');
    await schedule();
    await waitText('#schedule-management-pane', question);
    await waitText('#schedule-management-pane', '已暂停');
    await fit();
    assert.equal(writes.filter((path) => path === '/api/daily-watch').length, 1);
    assert.equal(
      writes.some((path) => /\/api\/conversations|\/api\/runs/.test(path)),
      false
    );
    assert.deepEqual(faults, []);
    assert.deepEqual(unexpected, []);
  }
);
