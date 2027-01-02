import test from 'node:test';
import assert from 'node:assert/strict';
import { launchOwnerWorkspacePreview } from '../scripts/acceptance/preview-owner-workspace.mjs';
import { ownerToolCatalog } from '../src/gui-host/tool-catalog.mts';

test('loopback preview fixture can start without PostgreSQL or external credentials', async (t) => {
  const app = await launchOwnerWorkspacePreview();
  t.after(() => app.close());
  const send = (path, options = {}) => fetch(app.origin + path, options);
  assert.equal((await send('/api/workspace')).status, 403);
  assert.equal((await send('/account/login')).status, 200);
  assert.equal((await send('/account/login.mjs')).status, 200);
  assert.equal((await send('/account/login.css')).status, 200);
  const login = (password) =>
    send('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: app.signIn.email, password })
    });
  assert.equal((await login('wrong synthetic password')).status, 401);
  const signedIn = await login(app.signIn.password);
  assert.equal(signedIn.status, 200);
  const cookie = signedIn.headers.get('set-cookie').split(';')[0];
  const options = { headers: { cookie } };
  const workspace = await (await send('/api/workspace', options)).json();
  assert.equal(workspace.capabilities.includes('daily-watch'), true);
  const schedules = await (await send('/api/schedule-management', options)).json();
  assert.equal(schedules.items[0].state, 'enabled');
  assert.equal(schedules.items[0].latest, null);
  assert.equal(schedules.items[1].state, 'paused');
  assert.equal(schedules.items[1].latest.state, 'completed');
  const watch = await (await send('/api/daily-watch', options)).json();
  assert.equal(watch.emailAvailable, false);
  assert.equal(watch.digest.available, false);
  const scoped = {
    headers: { cookie, 'x-owner-timeline-workspace': workspace.usageScope }
  };
  assert.equal((await send('/api/owner/memories', options)).status, 412);
  assert.equal(
    (
      await send('/api/owner/memories', {
        headers: { cookie, 'x-owner-timeline-workspace': 'foreign-fixture-scope' }
      })
    ).status,
    412
  );
  const memoryResponse = await send('/api/owner/memories', scoped);
  assert.equal(memoryResponse.status, 200);
  assert.equal((await memoryResponse.json()).memories.length, 2);
  app.setMemoryUnavailable(true);
  assert.equal((await send('/api/owner/memories', scoped)).status, 503);
  app.setScheduleUnavailable(true);
  assert.equal((await send('/api/schedule-management', options)).status, 503);
  app.setDataAvailable(false);
  assert.equal(
    Object.hasOwn(await (await send('/api/workspace', options)).json(), 'usageScope'),
    false
  );
  assert.equal(
    (
      await send('/api/owner/data/query', {
        method: 'POST',
        headers: { cookie },
        body: '{}'
      })
    ).status,
    403
  );
  assert.deepEqual(app.dataRequests, []);
  app.setMemoryUnavailable(false);
  assert.equal((await send('/api/owner/memories', scoped)).status, 412);
  assert.equal((await send('/api/owner/memories', options)).status, 200);
});

test(
  'split owner workspace uses real routes and fits both phone and desktop screens',
  {
    skip: !process.env.GUI_OWNER_PREVIEW_PUPPETEER
  },
  async (t) => {
    const { launch } = await import(process.env.GUI_OWNER_PREVIEW_PUPPETEER);
    const app = await launchOwnerWorkspacePreview();
    t.after(() => app.close());
    const browser = await launch({
      executablePath: process.env.GUI_OWNER_PREVIEW_CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    t.after(() => browser.close());
    const page = await browser.newPage(),
      faults = [];
    page.on('pageerror', (err) => faults.push(err.message));
    page.setDefaultTimeout(5000);
    const visiblePrimary = (selector) =>
      page.$eval(selector, (node) => {
        const r = node.getBoundingClientRect();
        return (
          r.height >= 44 &&
          r.right <= window.innerWidth &&
          r.left >= 0 &&
          r.bottom < window.innerHeight
        );
      });
    const pick = async (key) => {
      if (key === '#owner-memory-link' || key === '#schedule-management-link')
        await page.click('#office-personal-toggle');
      assert.ok(await visiblePrimary(key));
      await page.click(key);
    };
    const waitText = async (selector, text) => {
      try {
        await page.waitForFunction(
          (target, needle) => document.querySelector(target)?.textContent.includes(needle),
          {},
          selector,
          text
        );
      } catch (error) {
        const actual = await page.$eval(selector, (node) => node.textContent).catch(() => null);
        throw new Error(
          `Expected ${selector} to include ${JSON.stringify(text)}; got ${JSON.stringify(actual)}`,
          { cause: error }
        );
      }
    };
    assert.equal((await fetch(app.origin + '/api/workspace')).status, 403);
    const viewportFits = async (label) => {
      assert.ok(
        await page.evaluate(() => {
          if (document.documentElement.scrollWidth > innerWidth + 1) return false;
          return [
            ...document.querySelectorAll(
              '#reading-pane, #owner-memory-page, #schedule-management-pane'
            )
          ]
            .filter((node) => node.getClientRects().length && node.clientWidth > 0)
            .every((node) => node.scrollWidth <= node.clientWidth + 1);
        }),
        label + ' overflows the viewport'
      );
    };
    for (const width of [390, 1440, 320]) {
      await page.setViewport({ width, height: width < 600 ? 844 : 990, isMobile: width < 600 });
      // Actual account page and browser module, but ephemeral, loopback-only
      // credentials. A rejected attempt must not reveal or grant a session.
      await page.goto(app.origin + '/account/login');
      if (width !== 390) {
        await page.waitForSelector('#logout', { visible: true });
        await page.click('#logout');
      }
      await page.waitForSelector('#login button', { visible: true });
      if (width !== 390)
        assert.equal(await page.evaluate(() => document.activeElement.id), 'email');
      await viewportFits('login at ' + width);
      assert.equal(await page.title(), 'Fundlix · 工作台登录');
      assert.ok(
        await page.$eval('.login-card', (node) => {
          const rect = node.getBoundingClientRect();
          const radius = Number.parseFloat(getComputedStyle(node).borderTopLeftRadius);
          const heading = node.querySelector('h1');
          return (
            rect.left >= 0 &&
            rect.right <= innerWidth + 1 &&
            rect.top >= 0 &&
            rect.bottom <= innerHeight + 1 &&
            node.scrollWidth <= node.clientWidth + 1 &&
            radius <= Math.min(rect.width, rect.height) / 8 &&
            heading?.checkVisibility() &&
            heading.getBoundingClientRect().width > 0
          );
        }),
        'login card is readable, contained, and not a pill-shaped control at ' + width
      );
      for (const control of ['#email', '#password', '#login button']) {
        assert.ok(await visiblePrimary(control), 'login control must be visible and at least 44px');
        assert.ok(
          await page.$eval(
            control,
            (node) => Number.parseFloat(getComputedStyle(node).fontSize) >= 16
          ),
          'login control text must remain readable without mobile input zoom'
        );
      }
      await page.type('#email', app.signIn.email);
      await page.type('#password', 'incorrect fixture password');
      await page.click('#login button');
      await waitText('#status', '请核对账号邮箱和密码');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'password');
      assert.equal(await page.$eval('#email', (node) => node.value), app.signIn.email);
      await page.waitForFunction(() => document.querySelector('#password').value === '');
      assert.equal(await page.$eval('#session', (node) => node.hidden), true);
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
        await page.screenshot({ path: `test-output/owner-workspace-a-${width}-login-error.png` });
      if (width === 390) {
        // A broken connection is not a credential rejection; no automatic retry.
        await page.setOfflineMode(true);
        try {
          await page.type('#password', 'synthetic-offline-attempt');
          await page.click('#login button');
          await waitText('#status', '请检查网络后刷新页面');
          assert.equal(await page.$eval('#session', (node) => node.hidden), true);
          assert.doesNotMatch(
            await page.$eval('#status', (node) => node.textContent),
            /密码|TypeError|fetch/i
          );
        } finally {
          await page.setOfflineMode(false);
        }
      }
      await page.type('#password', app.signIn.password);
      await page.click('#login button');
      await page.waitForSelector('#owner-memory-link:not([hidden])');
      assert.equal(page.url(), app.origin + '/');
      await viewportFits('workspace at ' + width);
      const nav = await page.evaluate(() => {
        const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
        const brand = rect('.workbench-brand');
        const first = rect('#office-wealth-toggle');
        const middle = rect('#office-life-toggle');
        const last = rect('#office-personal-toggle');
        const history = rect('#history-toggle');
        const evidence = rect('#evidence-toggle');
        return {
          brandWidth: brand.width,
          sideLabels: ['#history-toggle', '#evidence-toggle'].map((id) => {
            const label = document.querySelector(id + ' span');
            const text = label.getBoundingClientRect();
            const icon = rect(id + ' svg');
            const button = rect(id);
            return {
              text: label.textContent,
              fits:
                text.width > 0 &&
                text.height > 0 &&
                text.left >= button.left &&
                text.right <= button.right &&
                text.top >= button.top &&
                text.bottom <= button.bottom,
              belowIcon: text.top >= icon.bottom - 1,
              besideIcon: text.left >= icon.right - 1
            };
          }),
          controlsSeparated:
            history.right <= brand.left + 1 &&
            brand.right <= first.left + 1 &&
            first.right <= middle.left + 1 &&
            middle.right <= last.left + 1 &&
            last.right <= evidence.left + 1,
          minTarget: Math.min(
            ...[history, first, middle, last, evidence].map((r) => Math.min(r.width, r.height))
          )
        };
      });
      assert.ok(
        nav.brandWidth >= 24 && nav.controlsSeparated,
        'identifiable, non-overlapping header at ' + width
      );
      assert.deepEqual(
        nav.sideLabels.map((label) => label.text),
        ['会话', '来源']
      );
      for (const label of nav.sideLabels)
        assert.ok(
          label.fits && (width <= 700 ? label.belowIcon : label.besideIcon),
          'legible in-place ' + label.text + ' label at ' + width
        );
      assert.ok(nav.minTarget >= 44, 'header touch target at ' + width);
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
        await page.screenshot({ path: `test-output/owner-workspace-a-${width}-home.png` });
      assert.equal(await page.$('#home-recommendations'), null);
      // Both tracks are ordinary navigation; neither selecting a track nor
      // preparing a question creates a conversation, order, or model request.
      const navigationWrites = [];
      const noteWrite = (request) => {
        if (request.method() !== 'GET') navigationWrites.push(new URL(request.url()).pathname);
      };
      page.on('request', noteWrite);
      try {
        assert.equal(
          await page.$eval(
            '#history',
            (e) => !!e.querySelector('#portfolio-link, #saved-research-link, #owner-memory-link')
          ),
          false
        );
        await page.focus('#office-life-toggle');
        await page.keyboard.press('Enter');
        await page.waitForSelector('#office-life:popover-open');
        if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
          await page.screenshot({ path: `test-output/family-office-${width}-life.png` });
        await page.keyboard.press('Escape');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'office-life-toggle');
        await page.click('#office-wealth-toggle');
        await page.waitForSelector('#office-wealth:popover-open');
        if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
          await page.screenshot({ path: `test-output/family-office-${width}-wealth.png` });
        assert.equal(
          await page.$eval(
            '#office-wealth',
            (e) =>
              e.getBoundingClientRect().right <= innerWidth && e.getBoundingClientRect().left >= 0
          ),
          true
        );
        const wealthExample = '#office-wealth [data-office-prompt]';
        const prompt = await page.$eval(wealthExample, (e) => e.textContent.trim());
        await page.click(wealthExample);
        assert.equal(await page.$eval('#question', (e) => e.value), prompt);
        assert.equal(await page.evaluate(() => document.activeElement.id), 'question');
        await page.click('#office-life-toggle');
        assert.equal(
          await page.$eval('#office-life [data-office-prompt]', (e) => e.disabled),
          true
        );
        assert.equal(await page.$eval('#question', (e) => e.value), prompt);
        await page.keyboard.press('Escape');
        await page.$eval('#question', (e) => {
          e.value = '';
          e.dispatchEvent(new Event('input', { bubbles: true }));
        });
        assert.deepEqual(navigationWrites, []);
      } finally {
        page.off('request', noteWrite);
      }
      const firstExample = '#question-examples button:first-child';
      await page.waitForSelector(firstExample, { visible: true });
      assert.ok(
        await visiblePrimary(firstExample),
        'phone and desktop can reach a concrete example'
      );
      const exampleWrites = [];
      const watchExample = (request) => {
        if (request.method() === 'POST') exampleWrites.push(request.url());
      };
      page.on('request', watchExample);
      try {
        const example = await page.$eval(firstExample + ' span', (node) => node.textContent);
        await page.focus(firstExample);
        await page.keyboard.press('Enter');
        await page.waitForFunction(
          (expected) => {
            const field = document.querySelector('#question');
            return document.activeElement === field && field.value === expected;
          },
          {},
          example
        );
        assert.equal(await page.$eval('#question-examples', (node) => node.hidden), true);
        await page.type('#question', '我想调整数字');
        // A stale activation must not overwrite the user's now-edited draft.
        await page.$eval('#question-examples button:last-child', (node) => node.click());
        assert.equal(await page.$eval('#question', (node) => node.value), example + '我想调整数字');
        await page.$eval('#question', (node) => {
          node.value = '';
          node.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await page.waitForSelector(firstExample, { visible: true });
        assert.deepEqual(
          exampleWrites,
          [],
          'prefilling an example must not send a model turn or create a conversation'
        );
      } finally {
        page.off('request', watchExample);
      }
      await page.waitForSelector('#owner-memory-link:not([hidden])');
      await pick('#owner-memory-link');
      await waitText('#owner-memory-page [role="status"]', '共 2 条');
      assert.equal(await visiblePrimary('[data-memory="add"]'), true);
      await viewportFits('memory at ' + width);
      await waitText('[data-memory="overview"]', '已启用 1 条');
      app.setMemoryUnavailable(true);
      await page.click('[data-memory="refresh"]');
      await waitText('#owner-memory-page [role="status"]', '暂时读不到');
      await waitText('[data-memory="overview"]', '上次读取');
      assert.equal((await page.$$('[data-memory="list"] li')).length, 2);
      assert.equal(await page.$eval('[data-memory="empty"]', (node) => node.hidden), true);
      app.setMemoryUnavailable(false);
      await page.click('[data-memory="refresh"]');
      await waitText('#owner-memory-page [role="status"]', '共 2 条');
      assert.equal(
        await page.$eval('[data-memory="back"]', (node) => node.textContent),
        '返回工作台'
      );
      assert.match(
        await page.$eval('#owner-memory-page p', (node) => node.textContent),
        /停用后不参与检索/
      );
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
        await page.screenshot({ path: `test-output/owner-workspace-a-${width}-memory.png` });
      await pick('#schedule-management-link');
      await waitText('#schedule-management-pane', '每个工作日关注黄金与纳指');
      assert.equal(await page.$eval('#owner-memory-page', (node) => node.hidden), true);
      assert.equal(await visiblePrimary('.workspace-page-primary'), true);
      await viewportFits('schedule at ' + width);
      // Editing at 390px adds a real watch to this shared fixture. The next
      // viewport must still test the seeded tasks, not their old list indices.
      const rowsByTitle = new Map();
      for (const row of await page.$$('.schedule-management-row')) {
        const title = await row.$eval('h2', (heading) => heading.textContent);
        rowsByTitle.set(title, row);
      }
      const activeRow = rowsByTitle.get('每个工作日关注黄金与纳指的增量信息');
      const pausedRow = rowsByTitle.get('整理当日值得跟进的基金公告');
      const digestRow = rowsByTitle.get('邮件摘要');
      assert.ok(activeRow && pausedRow && digestRow, 'seeded tasks are present at ' + width);
      const rowText = (row) => row.evaluate((node) => node.innerText);
      const activeText = await rowText(activeRow);
      const pausedText = await rowText(pausedRow);
      const digestText = await rowText(digestRow);
      assert.match(activeText, /已启用/);
      assert.match(activeText, /09:00 · 北京时间/);
      assert.match(activeText, /还没有执行记录/);
      assert.match(pausedText, /已暂停/);
      assert.match(pausedText, /2026-12-09.*已完成/);
      assert.match(digestText, /邮件摘要/);
      assert.match(digestText, /已暂停/);
      assert.match(digestText, /2026-12-09 · 邮件服务已接收，尚未核实送达/);
      assert.doesNotMatch(digestText, /已送达|等待更新/);
      // Scroll the actual receipt into view for the narrow-screen screenshot.
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1') {
        const receipt = await digestRow.$('.schedule-management-execution');
        await receipt.scrollIntoView();
        assert.ok(await receipt.isIntersectingViewport({ threshold: 1 }));
        await page.screenshot({
          path: `test-output/owner-workspace-a-${width}-digest-receipt.png`
        });
        await page.$eval('#reading-pane', (pane) => pane.scrollTo(0, 0));
      }
      const badgeOf = (row) =>
        row.$eval('.schedule-management-state', (node) => ({
          label: node.textContent,
          tone: node.dataset.tone,
          color: getComputedStyle(node).backgroundColor
        }));
      const badges = await Promise.all([badgeOf(activeRow), badgeOf(pausedRow)]);
      assert.equal(badges[0].label, '已启用');
      assert.equal(badges[0].tone, 'positive');
      assert.equal(badges[1].tone, 'neutral');
      assert.notEqual(badges[0].color, badges[1].color, 'pause must not look like enabled');
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
        await page.screenshot({ path: `test-output/owner-workspace-a-${width}-schedule.png` });
      // A data-only catalog must stay visible without a chat skill, and a
      // fixture response must never trigger a model or write into a conversation.
      await page.click('#schedule-management-pane > button');
      assert.equal(await page.$eval('#owner-tool-catalog', (node) => node.hidden), true);
      await page.click('#owner-direct-data-toggle');
      await page.waitForSelector('#owner-direct-data select', { visible: true });
      assert.equal(await page.$('#chart-skill'), null);
      const requestCount = app.dataRequests.length;
      await page.$eval('#owner-direct-data input[data-field=on]', (node) => {
        node.value = '2026-12-09';
        node.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const resultVisible = async (selector) =>
        page.$eval(selector, (node) => {
          const panel = node.closest('.direct-data-panel');
          const box = node.getBoundingClientRect();
          const visible = panel.getBoundingClientRect();
          const top = visible.top + panel.clientTop;
          const bottom = top + panel.clientHeight;
          return (
            box.top >= Math.max(top, 0) - 1 &&
            box.bottom <= Math.min(bottom, innerHeight) + 1 &&
            box.left >= 0 &&
            box.right <= innerWidth + 1 &&
            box.height > 0
          );
        });
      await page.click('#owner-direct-data button');
      await waitText('.direct-data-result', '1.234 %');
      assert.ok(
        await resultVisible('.direct-data-status'),
        'status is actually visible at ' + width
      );
      assert.ok(await resultVisible('.direct-data-value'), 'value is actually visible at ' + width);
      assert.deepEqual(app.dataRequests.slice(requestCount), [
        { handle: 'sofr', on: '2026-12-09' }
      ]);
      await viewportFits('data tools at ' + width);
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
        await page.screenshot({ path: `test-output/owner-workspace-a-${width}-data.png` });
      await page.$eval('#owner-direct-data input[data-field=on]', (node) => {
        node.value = '2026-12-08';
        node.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await page.click('#owner-direct-data button');
      await waitText('.direct-data-result', '请检查日期');
      assert.ok(
        await resultVisible('.direct-data-result'),
        'error is actually visible at ' + width
      );
      assert.deepEqual(app.dataRequests.slice(requestCount), [
        { handle: 'sofr', on: '2026-12-09' },
        { handle: 'sofr', on: '2026-12-08' }
      ]);
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
        await page.screenshot({ path: `test-output/owner-workspace-a-${width}-data-error.png` });
      app.setDataAvailable(false);
      await page.reload();
      await page.waitForFunction(() => !document.getElementById('owner-memory-link').hidden);
      assert.equal(await page.$eval('#owner-tool-catalog', (node) => node.hidden), true);
      assert.equal(await page.$eval('#owner-direct-data-disclosure', (node) => node.hidden), true);
      assert.equal(app.dataRequests.length, requestCount + 2);
      app.setDataAvailable(true);
      await page.reload();
      await page.waitForSelector('#owner-memory-link:not([hidden])');
      if (width !== 390) continue;
      await pick('#schedule-management-link');
      await waitText('#schedule-management-pane', '每个工作日关注黄金与纳指');
      app.setScheduleUnavailable(true);
      await page.click('#schedule-management-pane > button');
      await pick('#schedule-management-link');
      await waitText('#schedule-management-pane [role="status"]', '暂时读不到定时任务');
      assert.doesNotMatch(
        await page.$eval('#schedule-management-pane', (node) => node.textContent),
        /还没有定时任务/
      );
      app.setScheduleUnavailable(false);
      await page.$eval('#schedule-management-pane', (node) =>
        [...node.querySelectorAll('button')].find((x) => x.textContent === '重新加载').click()
      );
      await waitText('#schedule-management-pane', '每个工作日关注黄金与纳指');
      // Here the browser receives a synthetic, already-paired proposal projection.
      // The native PostgreSQL qualification covers actual model/tool/Run receipts.
      // No schedule write is possible until the user opens the review and saves it.
      await page.click('#schedule-management-pane > button');
      const question = '最近 12 小时发生的跟美股有关的消息，重点看纳斯达克';
      const draft = '创建定时任务，每天早上 九点告诉我' + question;
      let settingsReads = 0,
        submitted = false;
      const writes = [];
      const conversation = 'synthetic-schedule-card';
      const requestId = 'w' + '4'.repeat(24);
      const turns = [];
      const intercept = (request) => {
        const path = new URL(request.url()).pathname;
        const method = request.method();
        const reply = (value, status = 200) =>
          request.respond({
            status,
            contentType: 'application/json',
            body: JSON.stringify(value)
          });
        if (method === 'POST') writes.push(path);
        if (path === '/api/conversations' && method === 'POST')
          return reply({ id: conversation }, 201);
        if (path === '/api/conversations/' + conversation + '/messages' && method === 'POST') {
          const { question: text, messageId } = JSON.parse(request.postData());
          const proposal =
            text === draft
              ? {
                  kind: 'draft',
                  question,
                  localTime: '09:00',
                  requestId,
                  status: 'draft',
                  compilation: 'compiled',
                  compiledPrompt: '合成优化提示：' + question
                }
              : { kind: 'clarification', missing: 'time', requestId: 'w' + '5'.repeat(24) };
          submitted = true;
          turns.push({
            id: messageId,
            runId: 'run-' + turns.length,
            question: text,
            status: 'completed',
            phase: 'terminal',
            working: false,
            output: { answer: '合成结构化提议' },
            scheduleProposal: proposal,
            ...(proposal.kind === 'draft'
              ? {
                  actionCards: [
                    {
                      schemaVersion: 'workspace-action-card@1',
                      type: 'schedule-create',
                      status: 'awaiting-confirmation',
                      object: { type: 'scheduled-task' },
                      actionId: requestId
                    }
                  ]
                }
              : {})
          });
          return reply({ id: messageId, runId: turns.at(-1).runId, status: 'completed' }, 202);
        }
        if (path === '/api/conversations/' + conversation)
          return reply({ id: conversation, messages: turns });
        if (path === '/api/daily-watch' && method === 'GET' && ++settingsReads === 1 && submitted)
          return reply({ error: 'SYNTHETIC_SETTINGS_FAILURE' }, 503);
        return request.continue();
      };
      await page.setRequestInterception(true);
      page.on('request', intercept);
      try {
        await page.type('#question', '帮我每天上午洪水预警');
        await page.click('#send');
        await waitText('[aria-label="定时任务提议"]', '请告诉我具体执行时间');
        assert.equal(
          await page.$eval('[aria-label="定时任务提议"]', (node) => node.dataset.actionStatus),
          'proposed'
        );
        assert.equal(writes.filter((path) => path.startsWith('/api/daily-watch')).length, 0);
        await page.type('#question', draft);
        await page.click('#send');
        await page.waitForFunction(() =>
          [...document.querySelectorAll('[aria-label="定时任务提议"] button')].some(
            (node) => node.textContent === '核对并创建定时任务'
          )
        );
        assert.equal(writes.filter((path) => path.startsWith('/api/daily-watch')).length, 0);
        assert.equal(
          await page.$eval(
            '[data-action-type="schedule-create"][data-action-status="awaiting-confirmation"]',
            (node) => node.getAttribute('aria-label')
          ),
          '定时任务提议'
        );
        await page.$eval('[aria-label="定时任务提议"] button', (node) => node.click());
        await waitText('#schedule-status', '未保存任何改动');
        assert.equal(await page.$eval('#schedule-form-slot', (node) => node.hidden), true);
        assert.equal(await page.$eval('#daily-save', (node) => node.disabled), true);
        assert.ok(await visiblePrimary('#schedule-editor-retry'));
        await page.click('#schedule-editor-retry');
        await page.waitForFunction(() => !document.getElementById('daily-save').disabled);
        assert.equal(await page.$eval('#daily-question', (node) => node.value), question);
        assert.equal(
          await page.$eval('#daily-compiled-prompt', (node) => node.value),
          '合成优化提示：' + question
        );
        assert.equal(await page.$eval('#daily-time', (node) => node.value), '09:00');
        assert.equal(await page.$eval('#schedule-editor-retry', (node) => node.hidden), true);
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'daily-question');
        assert.equal(settingsReads, 2);
        assert.equal(writes.filter((path) => path.startsWith('/api/daily-watch')).length, 0);
        await page.click('#daily-save');
        await waitText('#schedule-action-notice', '定时任务已保存');
        await waitText('#schedule-management-pane', question);
        assert.deepEqual(
          writes.filter((path) => path.startsWith('/api/daily-watch')),
          ['/api/daily-watch']
        );
      } finally {
        await page.setRequestInterception(false);
        page.off('request', intercept);
      }
      const deletes = [];
      const recordDelete = (request) => {
        const path = new URL(request.url()).pathname;
        if (request.method() === 'POST' && path.endsWith('/archive')) deletes.push(path);
      };
      page.on('request', recordDelete);
      try {
        const handle = await page.evaluateHandle(
          (title) =>
            [...document.querySelectorAll('.schedule-management-row')]
              .find((row) => row.querySelector('h2')?.textContent === title)
              ?.querySelector('button:last-child'),
          question
        );
        const remove = handle.asElement();
        assert.ok(remove);
        assert.equal(await remove.evaluate((node) => node.textContent), '删除');
        page.once('dialog', (dialog) => dialog.dismiss());
        await remove.click();
        assert.deepEqual(deletes, []);
        page.once('dialog', (dialog) => dialog.accept());
        await remove.click();
        await page.waitForFunction(
          (title) =>
            ![...document.querySelectorAll('.schedule-management-row h2')].some(
              (node) => node.textContent === title
            ),
          {},
          question
        );
        assert.equal(deletes.length, 1);
        assert.match(deletes[0], /^\/api\/daily-watch\/w[0-9a-f]{24}\/archive$/u);
        await page.click('#schedule-management-pane > button');
        await pick('#schedule-management-link');
        await waitText('#schedule-management-pane', '每个工作日关注黄金与纳指');
        assert.doesNotMatch(
          await page.$eval('#schedule-management-pane', (node) => node.textContent),
          new RegExp(question, 'u')
        );
        assert.equal(deletes.length, 1);
      } finally {
        page.off('request', recordDelete);
      }
      await pick('#owner-memory-link');
      await page.waitForFunction(() => !document.querySelector('[data-memory="add"]').disabled);
      await page.click('[data-memory="add"]');
      await page.type('#owner-memory-body', '合成新增记忆');
      await page.click('[data-memory="save"]');
      await waitText('[data-memory="list"]', '合成新增记忆');
      page.once('dialog', (dialog) => dialog.accept());
      await page.click('[data-memory="list"] li:first-child button:last-child');
      await waitText('#owner-memory-page [role="status"]', '已删除');
    }
    assert.deepEqual(faults, []);
  }
);

test('first-use fixtures return authoritative empty lists only after service recovery', async (t) => {
  const app = await launchOwnerWorkspacePreview(0, { firstUse: true });
  t.after(() => app.close());
  const signedIn = await fetch(app.origin + '/preview/sign-in', { redirect: 'manual' });
  const cookie = signedIn.headers.get('set-cookie').split(';')[0];
  const options = { headers: { cookie } };
  const ws = await (await fetch(app.origin + '/api/workspace', options)).json();
  const scoped = { headers: { cookie, 'x-owner-timeline-workspace': ws.usageScope } };
  const memory = () => fetch(app.origin + '/api/owner/memories', scoped);
  const schedules = () => fetch(app.origin + '/api/schedule-management', options);
  app.setMemoryUnavailable(true);
  app.setScheduleUnavailable(true);
  assert.equal((await memory()).status, 503);
  assert.equal((await schedules()).status, 503);
  app.setMemoryUnavailable(false);
  app.setScheduleUnavailable(false);
  assert.deepEqual((await (await memory()).json()).memories, []);
  assert.deepEqual((await (await schedules()).json()).items, []);
  assert.deepEqual(app.dataRequests, []);
});

test(
  'first-use owner workspace never presents a failed initial read as an empty list',
  { skip: !process.env.GUI_OWNER_PREVIEW_PUPPETEER },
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
    const page = await browser.newPage();
    const faults = [];
    page.on('pageerror', (error) => faults.push(error.message));
    page.setDefaultTimeout(5000);
    const waitText = async (selector, text) => {
      await page.waitForFunction(
        (target, needle) => document.querySelector(target)?.textContent.includes(needle),
        {},
        selector,
        text
      );
    };
    const check = async (root, control, label) => {
      assert.ok(
        await page.$eval(
          root,
          (node) =>
            node.getClientRects().length > 0 &&
            node.scrollWidth <= node.clientWidth + 1 &&
            document.documentElement.scrollWidth <= innerWidth + 1
        ),
        label + ' must fit without horizontal overflow'
      );
      assert.ok(
        await page.$eval(control, (node) => {
          const bounds = node.getBoundingClientRect();
          return (
            !node.disabled &&
            bounds.height >= 44 &&
            bounds.width > 0 &&
            bounds.left >= 0 &&
            bounds.right <= innerWidth + 1 &&
            bounds.top >= 0 &&
            bounds.bottom <= innerHeight + 1
          );
        }),
        label + ' retry or primary action must be visible and usable'
      );
    };
    const shot = async (width, state) => {
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
        await page.screenshot({
          path: `test-output/owner-workspace-a-${width}-first-use-${state}.png`
        });
    };
    for (const width of [390, 1440, 320]) {
      app.setMemoryUnavailable(true);
      app.setScheduleUnavailable(true);
      await page.setViewport({ width, height: width < 600 ? 844 : 990, isMobile: width < 600 });
      await page.goto(app.origin + '/preview/sign-in');
      await page.waitForSelector('#office-personal-toggle', { visible: true });
      await page.click('#office-personal-toggle');
      await page.click('#owner-memory-link');
      const memoryStatus = '#owner-memory-page [data-memory="status"]';
      await waitText(memoryStatus, '暂时读不到记忆列表');
      assert.equal(await page.$eval('[data-memory="empty"]', (node) => node.hidden), true);
      assert.equal((await page.$$('[data-memory="list"] li')).length, 0);
      await check('#owner-memory-page', '[data-memory="refresh"]', 'memory error at ' + width);
      await shot(width, 'memory-error');
      app.setMemoryUnavailable(false);
      await page.click('[data-memory="refresh"]');
      await waitText(memoryStatus, '还没有保存的记忆');
      assert.equal(await page.$eval('[data-memory="empty"]', (node) => node.hidden), false);
      assert.equal((await page.$$('[data-memory="list"] li')).length, 0);
      await check('#owner-memory-page', '[data-memory="add"]', 'empty memory at ' + width);
      await shot(width, 'memory-empty');
      await page.click('#office-personal-toggle');
      await page.click('#schedule-management-link');
      const schedulePane = '#schedule-management-pane';
      const scheduleStatus = schedulePane + ' [role="status"]';
      const retry = schedulePane + ' > button:not(.workspace-page-back):not([hidden])';
      await waitText(scheduleStatus, '暂时读不到定时任务');
      assert.equal(await page.$eval('.schedule-management-empty', (node) => node.hidden), true);
      assert.doesNotMatch(
        await page.$eval(scheduleStatus, (node) => node.textContent),
        /还没有定时任务/
      );
      assert.equal((await page.$$('.schedule-management-row')).length, 0);
      await check(schedulePane, retry, 'schedule error at ' + width);
      assert.equal(await page.$eval(retry, (node) => node.textContent), '重新加载');
      await shot(width, 'schedule-error');
      app.setScheduleUnavailable(false);
      await page.click(retry);
      await waitText(scheduleStatus, '还没有定时任务');
      const guidance = await page.$eval('.schedule-management-empty', (node) => ({
        hidden: node.hidden,
        text: node.textContent,
        bounds: node.getBoundingClientRect().toJSON()
      }));
      assert.equal(guidance.hidden, false);
      assert.match(guidance.text, /09:00.*黄金与纳指.*18:00.*基金重要公告/);
      assert.match(guidance.text, /新建不代表已经执行/);
      assert.ok(guidance.bounds.x >= 0 && guidance.bounds.right <= width + 1);
      assert.ok(guidance.bounds.top >= 0 && guidance.bounds.bottom <= (width < 600 ? 844 : 990));
      assert.equal(await page.$(retry), null);
      assert.equal((await page.$$('.schedule-management-row')).length, 0);
      await check(schedulePane, '.workspace-page-primary', 'empty schedule at ' + width);
      await shot(width, 'schedule-empty');
    }
    assert.deepEqual(app.dataRequests, []);
    assert.deepEqual(faults, []);
  }
);

test(
  'a temporary initial workspace read can be retried without reloading or submitting',
  { skip: !process.env.GUI_OWNER_PREVIEW_PUPPETEER },
  async (t) => {
    const { launch } = await import(process.env.GUI_OWNER_PREVIEW_PUPPETEER);
    const app = await launchOwnerWorkspacePreview();
    t.after(() => app.close());
    const browser = await launch({
      executablePath: process.env.GUI_OWNER_PREVIEW_CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, isMobile: true });
    page.setDefaultTimeout(5000);
    const writes = [];
    const faults = [];
    page.on('pageerror', (error) => faults.push(error.message));
    let reads = 0;
    let deny = false;
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() !== 'GET') writes.push([request.method(), path]);
      if (path === '/api/workspace' && request.method() === 'GET') {
        reads++;
        if (deny || reads === 1)
          return request.respond({
            status: deny ? 403 : 503,
            contentType: 'text/plain',
            body: 'synthetic fixture'
          });
      }
      return request.continue();
    });
    await page.goto(app.origin + '/preview/sign-in');
    const retry = await page.waitForSelector('#workspace-entry-retry', { visible: true });
    assert.deepEqual(
      await page.evaluate(() => ({
        status: document.querySelector('#workspace-entry-status').textContent,
        sendDisabled: document.querySelector('#send').disabled,
        questionDisabled: document.querySelector('#question').disabled,
        introHidden: document.querySelector('#intro').hidden
      })),
      {
        status: '暂时无法连接工作台。可以重新连接，不会发送问题。',
        sendDisabled: true,
        questionDisabled: true,
        introHidden: true
      }
    );
    assert.equal(reads, 1);
    let navigations = 0;
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) navigations++;
    });
    await retry.click();
    await page.waitForSelector('#office-personal-toggle', { visible: true });
    assert.deepEqual(
      await page.evaluate(() => ({
        retryHidden: document.querySelector('#workspace-entry-state').hidden,
        sendDisabled: document.querySelector('#send').disabled,
        questionDisabled: document.querySelector('#question').disabled,
        title: document.querySelector('#mode-heading').textContent,
        introHidden: document.querySelector('#intro').hidden
      })),
      {
        retryHidden: true,
        sendDisabled: true,
        questionDisabled: false,
        title: '今天想为家里安排什么？',
        introHidden: false
      }
    );
    await page.type('#question', '合成恢复后的问题');
    assert.equal(await page.$eval('#send', (node) => node.disabled), false);
    await page.$eval('#question', (node) => {
      node.value = '';
      node.dispatchEvent(new Event('input', { bubbles: true }));
    });
    assert.equal(await page.$eval('#send', (node) => node.disabled), true);
    assert.equal(reads, 2);
    assert.equal(navigations, 0);
    deny = true;
    await page.goto(app.origin);
    await page.waitForFunction(() =>
      document.querySelector('#workspace-entry-status').textContent.includes('工作区权限')
    );
    assert.equal(await page.$eval('#send', (node) => node.disabled), true);
    assert.equal(await page.$eval('#workspace-entry-retry', (node) => node.hidden), true);
    assert.equal(reads, 3);
    assert.deepEqual(writes, []);
    assert.deepEqual(faults, []);
  }
);

test(
  'an unrelated original-turn receipt preserves a waiting clarification draft and readback controls',
  { skip: !process.env.GUI_OWNER_PREVIEW_PUPPETEER, timeout: 40000 },
  async (t) => {
    const { launch } = await import(process.env.GUI_OWNER_PREVIEW_PUPPETEER);
    const app = await launchOwnerWorkspacePreview();
    t.after(() => app.close());
    const browser = await launch({
      executablePath: process.env.GUI_OWNER_PREVIEW_CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    t.after(() => browser.close());
    const id = 'synthetic-clarification-draft';
    const conversationPath = '/api/conversations/' + id;
    const scope = 'synthetic-clarification-owner';
    const deadlineAt = Date.now() + 60000;
    const waiting = {
      questionId: 'clarify-q',
      questionHash: 'clarify-hash',
      responseId: 'clarify-response',
      question: '请选择基金',
      deadlineAt,
      state: 'waiting',
      canAnswer: true
    };
    // An earlier completed memory suggestion and a later waiting clarification
    // can coexist without a Worker. Delay the authorized synthetic receipt while
    // the user edits the new clarification; no model or actual store is called.
    const memoryTurn = (n, saved) => ({
      id: 'memory-' + n,
      runId: 'memory-run-' + n,
      status: 'completed',
      phase: null,
      working: false,
      question: '先前合成问题 ' + n,
      output: { answer: '先前合成回答 ' + n },
      memoryCapture: saved.has(n)
        ? {
            decision: 'suggested',
            status: 'saved',
            body: '合成偏好 ' + n,
            id: '01234567-89ab-cdef-0123-456789abcdef',
            version: n
          }
        : {
            decision: 'suggested',
            status: 'confirmation-required',
            body: '合成偏好 ' + n,
            callId: 'memory-call-' + n
          }
    });
    for (const width of [1280, 390]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(5000);
      await page.setViewport({ width, height: 844, isMobile: width === 390 });
      const faults = [],
        writes = [],
        clarificationScopes = [],
        scopedReads = [],
        saved = new Set(),
        releases = new Map();
      let committed = false;
      page.on('pageerror', (error) => faults.push(error.message));
      await page.setRequestInterception(true);
      page.on('request', async (request) => {
        const path = new URL(request.url()).pathname,
          method = request.method();
        const send = (body, status = 200) =>
          request.respond({ status, contentType: 'application/json', body: JSON.stringify(body) });
        if (method === 'GET' && path === '/api/workspace')
          return send({
            projectId: 'synthetic-project',
            mode: 'live-research',
            liveNotice: { freeform: true },
            capabilities: [],
            usageScope: scope,
            conversations: [{ id, title: '合成对话' }],
            sources: [],
            turnPagination: true
          });
        if (method === 'GET' && path === conversationPath) {
          if (request.headers()['x-owner-timeline-workspace'])
            scopedReads.push(request.headers()['x-owner-timeline-workspace']);
          return send({
            id,
            older: null,
            messages: [
              memoryTurn(1, saved),
              memoryTurn(2, saved),
              memoryTurn(3, saved),
              {
                id: 'clarification',
                runId: 'original-run',
                phase: 'awaiting-response',
                status: 'active',
                working: false,
                question: '当前合成研究',
                clarification: committed
                  ? { ...waiting, state: 'received', canAnswer: false, answer: '合成补充' }
                  : waiting
              }
            ]
          });
        }
        if (method === 'POST') {
          writes.push([path, JSON.parse(request.postData() ?? '{}')]);
          const memory = /\/messages\/memory-(\d)\/confirm-memory$/.exec(path);
          if (memory) {
            const n = Number(memory[1]);
            if (n === 3) return send({ error: 'FIXTURE_MEMORY_RESPONSE_LOST' }, 503);
            await new Promise((resolve) => releases.set(n, resolve));
            saved.add(n);
            return send(memoryTurn(n, saved).memoryCapture);
          }
          if (path === conversationPath + '/messages/clarification/clarification') {
            clarificationScopes.push(request.headers()['x-owner-timeline-workspace']);
            return send({ error: 'FIXTURE_RESPONSE_LOST' }, 503);
          }
          return send({ error: 'UNEXPECTED_WRITE' }, 400);
        }
        return request.continue();
      });
      await page.goto(app.origin + '/preview/sign-in');
      const panel = '[aria-label="研究补充"]',
        input = panel + ' textarea',
        action = panel + ' button';
      await page.waitForSelector(input, { visible: true });
      await page.click('[data-turn-id="memory-1"] .workspace-memory-receipt button');
      await page.waitForFunction(
        () =>
          document.querySelector('[data-turn-id="memory-1"] .workspace-memory-receipt button')
            .disabled
      );
      await page.focus(input);
      await page.type(input, '合成补充');
      await page.$eval(input, (node) => node.setSelectionRange(1, 3));
      assert.equal(await page.$eval(input, (node) => node.value), '合成补充');
      // The handler may not have observed the request by the time a disabled
      // button is rendered. Deliver the response only after it is observed.
      for (let i = 0; !releases.has(1) && i < 100; i++)
        await new Promise((done) => setTimeout(done, 20));
      assert.ok(releases.has(1));
      releases.get(1)();
      await page.waitForFunction(() =>
        document
          .querySelector('[data-turn-id="memory-1"] .workspace-memory-receipt')
          .textContent.includes('已保存记忆')
      );
      assert.deepEqual(
        await page.$eval(input, (node) => ({
          text: node.value,
          focused: document.activeElement === node,
          start: node.selectionStart,
          end: node.selectionEnd
        })),
        { text: '合成补充', focused: true, start: 1, end: 3 }
      );
      const unknown = '[data-turn-id="memory-3"] .workspace-action-card';
      await page.click(unknown + ' button');
      await page.waitForFunction(
        (selector) =>
          document.querySelector(selector)?.dataset.actionStatus === 'unknown' &&
          document.querySelector(selector + ' button')?.textContent === '核对原记忆状态',
        {},
        unknown
      );
      await page.click(unknown + ' button');
      await page.waitForFunction(
        (selector) => document.querySelector(selector)?.textContent.includes('尚未读回保存结果'),
        {},
        unknown
      );
      assert.equal(await page.$eval(unknown + ' button', (el) => el.textContent), '核对原记忆状态');
      await page.click('[data-turn-id="memory-2"] .workspace-memory-receipt button');
      await page.click(action);
      await page.waitForFunction(
        (selector) => document.querySelector(selector).textContent === '核对原任务状态',
        {},
        action
      );
      for (let i = 0; !releases.has(2) && i < 100; i++)
        await new Promise((done) => setTimeout(done, 20));
      assert.ok(releases.has(2));
      releases.get(2)();
      await page.waitForFunction(() =>
        document
          .querySelector('[data-turn-id="memory-2"] .workspace-memory-receipt')
          .textContent.includes('已保存记忆')
      );
      assert.deepEqual(
        await page.$eval(input, (node) => ({ text: node.value, readOnly: node.readOnly })),
        { text: '合成补充', readOnly: true }
      );
      assert.equal(await page.$eval(action, (node) => node.textContent), '核对原任务状态');
      assert.equal(
        await page.$eval(unknown + ' button', (el) => el.textContent),
        '核对原记忆状态',
        'unrelated memory receipt must not restore a previous write button'
      );
      committed = true;
      await page.click(action);
      await page.waitForFunction(
        (selector) =>
          document.querySelector(selector).textContent.includes('你的补充：合成补充') &&
          !document.querySelector(selector + ' textarea'),
        {},
        panel
      );
      assert.equal(await page.$eval(unknown + ' button', (el) => el.textContent), '核对原记忆状态');
      saved.add(3);
      await page.click(unknown + ' button');
      await page.waitForFunction(
        (selector) =>
          document.querySelector(selector)?.dataset.actionStatus === 'succeeded' &&
          !document.querySelector(selector + ' button'),
        {},
        unknown
      );
      assert.deepEqual(writes, [
        [conversationPath + '/messages/memory-1/confirm-memory', { callId: 'memory-call-1' }],
        [conversationPath + '/messages/memory-3/confirm-memory', { callId: 'memory-call-3' }],
        [conversationPath + '/messages/memory-2/confirm-memory', { callId: 'memory-call-2' }],
        [
          conversationPath + '/messages/clarification/clarification',
          {
            expectedRunId: 'original-run',
            questionId: 'clarify-q',
            questionHash: 'clarify-hash',
            responseId: 'clarify-response',
            text: '合成补充'
          }
        ]
      ]);
      assert.deepEqual(clarificationScopes, [scope]);
      assert.deepEqual(scopedReads, [scope, scope, scope]);
      assert.deepEqual(faults, []);
      await page.close();
    }
  }
);

test(
  'saved action receipt details are keyboard-readable and discard stale success on an original-turn readback',
  { skip: !process.env.GUI_OWNER_PREVIEW_PUPPETEER, timeout: 60000 },
  async (t) => {
    const { launch } = await import(process.env.GUI_OWNER_PREVIEW_PUPPETEER);
    const app = await launchOwnerWorkspacePreview();
    t.after(() => app.close());
    const browser = await launch({
      executablePath: process.env.GUI_OWNER_PREVIEW_CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    t.after(() => browser.close());

    // Actual browser/card shell and same Owner conversation; all returned
    // objects are synthetic, every write and every off-origin request is denied.
    const id = 'synthetic-saved-action-receipts',
      scope = 'synthetic-saved-receipt-owner',
      path = '/api/conversations/' + id,
      memoryId = '01234567-89ab-cdef-0123-456789abcdef',
      legacyId = '12345678-abcd-ef01-2345-6789abcdef01',
      scheduleId = 'w' + '1'.repeat(24),
      archiveId = 'w' + '2'.repeat(24);
    const turn = (name, extra = {}) => ({
      id: name,
      runId: 'run-' + name,
      status: 'completed',
      phase: null,
      working: false,
      question: '合成操作：' + name,
      output: { answer: '这是本地合成读回。' },
      ...extra
    });
    const memory = (objectId, version) => ({
      decision: 'explicit',
      status: 'saved',
      body: '合成偏好',
      id: objectId,
      version
    });
    const memoryCard = (objectId, version) => ({
      schemaVersion: 'workspace-action-card@1',
      type: 'memory-update',
      status: 'succeeded',
      decision: 'explicit',
      object: { type: 'owner-memory', id: objectId },
      body: '合成偏好',
      receipt: { id: objectId, version }
    });
    const schedule = (objectId, archived = false) => ({
      kind: 'draft',
      question: '合成提醒（不发送）',
      localTime: '09:00',
      requestId: objectId,
      status: 'saved',
      compilation: 'compiled',
      compiledPrompt: '合成提示词',
      enabled: !archived,
      ...(archived ? { archived: true } : {})
    });
    const scheduleCard = (objectId, archived = false) => ({
      schemaVersion: 'workspace-action-card@1',
      type: 'schedule-create',
      status: 'succeeded',
      object: { type: 'scheduled-task', id: objectId },
      receipt: { id: objectId },
      actionId: objectId,
      ...(archived ? { disposition: 'archived' } : {})
    });

    for (const width of [1280, 390]) {
      const context = await browser.createBrowserContext();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(8000);
        await page.setViewport({
          width,
          height: 844,
          isMobile: width === 390,
          hasTouch: width === 390
        });
        const faults = [],
          writes = [],
          external = [],
          reads = [];
        let revised = false;
        page.on('pageerror', (error) => faults.push(error.message));
        await page.setRequestInterception(true);
        page.on('request', async (request) => {
          const url = new URL(request.url()),
            method = request.method();
          if (url.origin !== app.origin) {
            external.push(url.origin);
            return request.abort();
          }
          const send = (body, status = 200) =>
            request.respond({
              status,
              contentType: 'application/json',
              body: JSON.stringify(body)
            });
          if (method !== 'GET') {
            writes.push([method, url.pathname]);
            return send({ error: 'UNEXPECTED_SYNTHETIC_WRITE' }, 400);
          }
          if (url.pathname === '/api/workspace')
            return send({
              projectId: 'synthetic-owner',
              mode: 'live-research',
              liveNotice: { freeform: true },
              capabilities: [],
              usageScope: scope,
              conversations: [{ id, title: '合成保存回执' }],
              sources: [],
              turnPagination: true
            });
          if (url.pathname === path) {
            reads.push({
              state: revised ? 'revised' : 'initial',
              scope: request.headers()['x-owner-timeline-workspace'] ?? null,
              through: url.searchParams.get('through')
            });
            return send({
              id,
              title: '合成保存回执',
              older: null,
              messages: [
                turn('modern-memory', {
                  memoryCapture: memory(memoryId, 7),
                  // Same original turn and legacy object. A mismatching current
                  // structured receipt must invalidate success, not show old ID.
                  actionCards: [
                    revised
                      ? {
                          ...memoryCard(memoryId, 7),
                          receipt: { id: legacyId, version: 7 }
                        }
                      : memoryCard(memoryId, 7)
                  ]
                }),
                turn('legacy-memory', {
                  memoryCapture: revised
                    ? { decision: 'explicit', status: 'disabled' }
                    : memory(legacyId, 2)
                }),
                turn('active-schedule', {
                  scheduleProposal: revised
                    ? { ...schedule(scheduleId), status: 'unknown' }
                    : schedule(scheduleId),
                  actionCards: [scheduleCard(scheduleId)]
                }),
                turn('archived-schedule', {
                  scheduleProposal: schedule(archiveId, true),
                  actionCards: [scheduleCard(archiveId, true)]
                }),
                // The existing normal polling path is sufficient. The synthetic
                // last turn stays working only until its next read is released.
                turn(
                  'poll-carrier',
                  revised ? {} : { status: 'active', phase: 'running', working: true }
                )
              ]
            });
          }
          return request.continue();
        });
        await page.goto(app.origin + '/preview/sign-in');

        const panel = (name) => '[data-turn-id="' + name + '"] .workspace-action-card';
        const details = (name) => panel(name) + ' .workspace-action-receipt';
        const focusByTab = async (selector) => {
          for (let i = 0; i < 160; i++) {
            await page.keyboard.press('Tab');
            if (await page.evaluate((s) => document.activeElement.matches(s), selector)) return;
          }
          assert.fail('Cannot reach receipt summary by keyboard: ' + selector);
        };
        const inspectReceipt = async (name, objectId, note, archived = false) => {
          const selector = details(name),
            summary = selector + ' > summary';
          await page.waitForSelector(summary, { visible: true });
          assert.equal(await page.$eval(selector, (node) => node.open), false);
          assert.equal(
            await page.$eval(summary, (node) => node.textContent),
            archived ? '原保存回执' : '保存回执'
          );
          await focusByTab(summary);
          const focus = await page.$eval(summary, (node) => ({
            visible: node.matches(':focus-visible'),
            outlined: getComputedStyle(node).outlineStyle !== 'none',
            height: node.getBoundingClientRect().height,
            coarse: matchMedia('(pointer: coarse)').matches
          }));
          assert.equal(focus.visible && focus.outlined, true);
          if (width === 390) {
            assert.equal(focus.coarse, true);
            assert.ok(focus.height >= 44, 'real touch target must be at least 44px');
          }
          await page.keyboard.press('Enter');
          await page.waitForFunction((s) => document.querySelector(s).open, {}, selector);
          const result = await page.$eval(selector, (node) => {
            const bounds = node.getBoundingClientRect();
            return {
              text: node.innerText,
              fits:
                bounds.left >= 0 &&
                bounds.right <= innerWidth + 1 &&
                node.scrollWidth <= node.clientWidth + 1 &&
                [...node.querySelectorAll('p')].every((p) => p.scrollWidth <= p.clientWidth + 1) &&
                document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
            };
          });
          assert.ok(
            result.text.includes('对象编号：' + objectId),
            name + ' shows exact original object'
          );
          assert.ok(result.text.includes(note), name + ' shows actual save scope');
          assert.equal(result.fits, true, name + ' receipt must fit its real viewport');
          if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
            await page.screenshot({
              path: 'test-output/owner-workspace-a-' + width + '-receipt-' + name + '.png'
            });
        };
        await inspectReceipt('modern-memory', memoryId, '记忆版本：7');
        await inspectReceipt('legacy-memory', legacyId, '记忆版本：2');
        await inspectReceipt('active-schedule', scheduleId, '这是保存记录，不代表已执行或已送达。');
        await inspectReceipt(
          'archived-schedule',
          archiveId,
          '仅为原保存记录，不代表当前可用或已执行。',
          true
        );
        assert.equal(
          await page.$eval(panel('archived-schedule'), (node) => node.dataset.actionTone),
          'neutral'
        );
        assert.equal(await page.$(panel('archived-schedule') + ' button'), null);
        // Leave old receipts visibly open. The natural readback of those same
        // rows, not a reload or new conversation, must discard their old identity.
        revised = true;
        await page.waitForFunction(() => {
          const card = (name) =>
            document.querySelector('[data-turn-id="' + name + '"] .workspace-action-card');
          return (
            card('modern-memory')?.dataset.actionStatus === 'unknown' &&
            card('legacy-memory')?.dataset.actionStatus === 'failed' &&
            card('active-schedule')?.dataset.actionStatus === 'unknown'
          );
        });
        for (const [name, objectId, text] of [
          ['modern-memory', memoryId, '未确认保存记忆'],
          ['legacy-memory', legacyId, '这条记忆已停用'],
          ['active-schedule', scheduleId, '暂未确认任务状态']
        ]) {
          const status = await page.$eval(panel(name), (node) => ({
            text: node.textContent,
            receipt: Boolean(node.querySelector('.workspace-action-receipt')),
            actions: [...node.querySelectorAll('button')].map((button) => button.textContent)
          }));
          assert.equal(status.receipt, false, 'old successful receipt removed for ' + name);
          assert.ok(status.text.includes(text));
          assert.ok(!status.text.includes(objectId), 'old receipt identity must not remain');
          assert.deepEqual(status.actions, name === 'active-schedule' ? ['核对定时任务状态'] : []);
        }
        assert.ok(reads.some((read) => read.state === 'initial'));
        assert.ok(reads.some((read) => read.state === 'revised'));
        // The only remaining schedule action is original-scope GET readback.
        // Activate it by keyboard and verify its explicit original message binding.
        await focusByTab(panel('active-schedule') + ' button');
        const beforeReadback = reads.length;
        await page.keyboard.press('Enter');
        await page.waitForFunction(
          (selector) => {
            const card = document.querySelector(selector);
            return (
              card?.dataset.actionStatus === 'unknown' && !card.querySelector('button').disabled
            );
          },
          {},
          panel('active-schedule')
        );
        assert.ok(
          reads
            .slice(beforeReadback)
            .some(
              (read) =>
                read.state === 'revised' &&
                read.scope === scope &&
                read.through === 'active-schedule'
            ),
          'unknown schedule readback uses the same Owner and original message'
        );
        assert.equal(await page.$(details('active-schedule')), null);
        if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
          await page.screenshot({
            path: 'test-output/owner-workspace-a-' + width + '-receipt-unknown.png'
          });
        assert.deepEqual(writes, []);
        assert.deepEqual(external, []);
        assert.deepEqual(faults, []);
      } finally {
        await context.close();
      }
    }
  }
);

test(
  'composer sends Enter once, respects IME and draft retries, and separates research tools from direct data',
  { skip: !process.env.GUI_OWNER_PREVIEW_PUPPETEER, timeout: 60000 },
  async (t) => {
    const { launch } = await import(process.env.GUI_OWNER_PREVIEW_PUPPETEER);
    const app = await launchOwnerWorkspacePreview();
    t.after(() => app.close());
    const browser = await launch({
      executablePath: process.env.GUI_OWNER_PREVIEW_CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    t.after(() => browser.close());
    const id = 'synthetic-composer';
    const route = '/api/conversations/' + id;
    const toolCatalog = ownerToolCatalog({
      acceptsPdf: true,
      connectivity: { web: true, linkedPdf: true, search: 'exa-public-preview', wind: true },
      chartAvailable: true,
      chartAuto: true,
      dailyBrief: true,
      dataAvailable: true
    });
    // Only the synthetic workspace/demo response is intercepted. The actual signed-in
    // browser renderer and independently scoped preview Data route run unchanged.
    for (const width of [390, 1280, 320]) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.setViewport({
        width,
        height: width <= 390 ? 844 : 900,
        isMobile: width <= 390,
        hasTouch: width <= 390
      });
      const writes = [],
        messages = [],
        faults = [],
        unexpected = [],
        portfolio = [];
      let release,
        holdNext = false,
        held = false,
        failNext = false;
      page.on('pageerror', (error) => faults.push(error.message));
      await page.setRequestInterception(true);
      page.on('request', async (request) => {
        const path = new URL(request.url()).pathname,
          method = request.method();
        const send = (body, status = 200) =>
          request.respond({ status, contentType: 'application/json', body: JSON.stringify(body) });
        if (!request.url().startsWith(app.origin + '/')) return request.abort();
        if (method === 'GET' && path === '/api/workspace')
          return send({
            projectId: 'synthetic-composer-project',
            mode: 'live-research',
            liveNotice: { freeform: true, connectivity: { web: true, linkedPdf: true } },
            capabilities: [
              'owner-memory',
              'owner-memory-capture',
              'schedule-management',
              'daily-watch',
              'deep-research',
              'financial-chart-skill',
              'pdf-attachment'
            ],
            reasoningEffort: { status: 'available', options: ['low', 'high', 'max'] },
            toolCatalog,
            usageScope: 'synthetic-preview-scope',
            dataSources: [{ title: '合成 SOFR', handle: 'sofr', unit: '%', basis: '合成数据' }],
            conversations: [{ id, title: '合成会话' }],
            sources: [],
            turnPagination: true
          });
        if (method === 'GET' && path === route) return send({ id, older: null, messages });
        if (method === 'POST' && path === '/api/owner/portfolio/query') {
          portfolio.push(JSON.parse(request.postData() || '{}'));
          return send({ status: 'unavailable', message: '合成实际持仓未提供' });
        }
        if (method === 'POST' && path === route + '/messages') {
          const body = JSON.parse(request.postData() || '{}');
          writes.push(body);
          if (holdNext) {
            holdNext = false;
            held = true;
            await new Promise((resolve) => {
              release = resolve;
            });
            held = false;
          }
          if (failNext) {
            failNext = false;
            return send({ error: 'FIXTURE_LOST_RECEIPT' }, 503);
          }
          const runId = 'synthetic-run-' + writes.length;
          messages.push({
            id: body.messageId,
            runId,
            status: 'completed',
            working: false,
            question: body.question,
            output: { answer: '合成回答（非真实模型）' }
          });
          return send({ id: body.messageId, runId, status: 'completed' }, 201);
        }
        if (
          method !== 'GET' &&
          !['/api/auth/sign-in/email', '/api/auth/sign-out', '/api/owner/data/query'].includes(path)
        ) {
          unexpected.push([method, path]);
          return send({ error: 'UNEXPECTED_WRITE' }, 400);
        }
        return request.continue();
      });
      await page.goto(app.origin + '/preview/sign-in');
      await page.waitForSelector('#question:not([disabled])');
      await page.waitForFunction(() => !document.querySelector('#intro').hidden);
      const panelFits = async (id) =>
        page.$eval(id + ' .composer-panel', (panel) => {
          const rect = panel.getBoundingClientRect(),
            question = document.querySelector('#question').getBoundingClientRect();
          return (
            panel.checkVisibility() &&
            rect.left >= 0 &&
            rect.right <= innerWidth + 1 &&
            rect.top >= -1 &&
            rect.bottom <= question.top + 1 &&
            document.documentElement.scrollWidth <= innerWidth + 1
          );
        });
      assert.equal(await page.$eval('#question', (node) => node.enterKeyHint), 'send');
      assert.equal(await page.$eval('#send', (node) => node.disabled), true);
      await page.click('#owner-tool-catalog-toggle');
      assert.ok(
        await panelFits('#owner-tool-catalog'),
        'analysis panel fits above draft at ' + width
      );
      assert.equal(await page.$('#owner-tool-catalog select'), null);
      assert.equal(await page.$('#chart-skill-clear'), null);
      assert.ok((await page.$eval('#owner-tool-list', (node) => node.innerText)).includes('PDF'));
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval('#owner-tool-catalog', (node) => node.open), false);
      assert.equal(
        await page.evaluate(() => document.activeElement.id),
        'owner-tool-catalog-toggle'
      );
      await page.click('#owner-tool-catalog-toggle');
      await page.click('#question');
      assert.equal(await page.$eval('#owner-tool-catalog', (node) => node.open), false);
      await page.type('#question', '未发送草稿');
      await page.click('#owner-direct-data-toggle');
      await page.waitForSelector('#owner-direct-data select', { visible: true });
      assert.ok(
        await panelFits('#owner-direct-data-disclosure'),
        'data panel fits above draft at ' + width
      );
      if (width === 390) {
        await page.setViewport({ width, height: 340, isMobile: true, hasTouch: true });
        await page.waitForFunction(() => {
          const panel = document.querySelector('#owner-direct-data');
          return (
            document.documentElement.dataset.veryShortViewport === 'true' &&
            panel.scrollHeight > panel.clientHeight
          );
        });
        assert.ok(
          await panelFits('#owner-direct-data-disclosure'),
          'data remains scrollable above draft at keyboard height'
        );
        assert.ok(
          await page.$eval('#send', (node) => {
            const rect = node.getBoundingClientRect();
            return rect.height >= 44 && rect.bottom <= innerHeight + 1;
          }),
          'send remains visible at keyboard height'
        );
        await page.setViewport({ width, height: 844, isMobile: true, hasTouch: true });
        await page.waitForFunction(
          () => document.documentElement.dataset.veryShortViewport === 'false'
        );
      }
      const dataCount = app.dataRequests.length;
      await page.$eval('#owner-direct-data input[data-field=on]', (node) => {
        node.value = '2026-12-09';
        node.dispatchEvent(new Event('input', { bubbles: true }));
        node.focus();
      });
      await page.$eval('#owner-direct-data input[data-field=on]', (node) => {
        node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        node.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' })
        );
        node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      });
      assert.equal(app.dataRequests.length, dataCount);
      await page.keyboard.press('Enter');
      await page.waitForFunction(() =>
        document.querySelector('.direct-data-value')?.textContent.includes('1.234')
      );
      assert.deepEqual(app.dataRequests.slice(dataCount), [{ handle: 'sofr', on: '2026-12-09' }]);
      assert.equal(writes.length, 0);
      assert.equal(await page.$eval('#question', (node) => node.value), '未发送草稿');
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval('#owner-direct-data-disclosure', (node) => node.open), false);
      assert.equal(
        await page.evaluate(() => document.activeElement.id),
        'owner-direct-data-toggle'
      );
      await page.click('#research-settings-toggle');
      assert.ok(
        await panelFits('#research-settings'),
        'research panel fits above draft at ' + width
      );
      await page.select('#research-depth', 'deep');
      await page.keyboard.press('Escape');
      await page.$eval('#question', (node) => {
        node.value = '';
        node.dispatchEvent(new Event('input', { bubbles: true }));
        node.focus();
      });
      await page.keyboard.press('Enter');
      assert.equal(writes.length, 0);
      await page.type('#question', '根据季度数据画个收入图并解释');
      await page.keyboard.down('Shift');
      await page.keyboard.press('Enter');
      await page.keyboard.up('Shift');
      await page.type('#question', '第二行');
      assert.equal(
        await page.$eval('#question', (node) => node.value),
        '根据季度数据画个收入图并解释\n第二行'
      );
      await page.$eval('#question', (node) => {
        node.dispatchEvent(
          new CompositionEvent('compositionstart', { bubbles: true, data: '合成' })
        );
        node.dispatchEvent(
          new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            key: 'Enter',
            isComposing: true
          })
        );
        node.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' })
        );
        node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '合成' }));
        node.dispatchEvent(
          new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            key: 'Enter',
            keyCode: 229,
            which: 229
          })
        );
        node.dispatchEvent(
          new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            key: 'Enter',
            repeat: true
          })
        );
      });
      assert.equal(writes.length, 0);
      holdNext = true;
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('#send').dataset.sending === 'true');
      for (let attempt = 0; !held && attempt < 100; attempt++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      assert.ok(held);
      assert.equal(writes.length, 1);
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      assert.equal(writes.length, 1);
      release();
      await page.waitForFunction(() =>
        document.querySelector('#transcript').textContent.includes('合成回答')
      );
      assert.equal(writes[0].question, '根据季度数据画个收入图并解释\n第二行');
      assert.equal(writes[0].researchDepth, 'deep');
      assert.equal(Object.hasOwn(writes[0], 'chartSkill'), false);
      assert.equal(writes[0].skillId, 'auto');
      assert.equal(await page.$eval('#question', (node) => node.value), '');
      failNext = true;
      await page.focus('#question');
      const priorQuestion = '今天9点告诉我的消息是什么？';
      await page.type('#question', priorQuestion);
      await page.keyboard.press('Enter');
      await page.waitForFunction(
        () =>
          document.querySelector('#send').dataset.retry === 'true' &&
          !document.querySelector('#send').disabled
      );
      assert.equal(writes.length, 2);
      await page.keyboard.press('Enter');
      assert.equal(writes.length, 2);
      assert.equal(await page.$eval('#question', (node) => node.readOnly), true);
      await page.click('#send');
      await page.waitForFunction(
        () =>
          !document.querySelector('#question').readOnly &&
          document.querySelectorAll('#transcript .turn').length === 2
      );
      assert.equal(writes[1].question, priorQuestion);
      assert.deepEqual(writes[1], writes[2]);
      if (width === 390) {
        for (const question of [
          '我买了什么',
          '我买了什么基金？',
          '我之前告诉过你我买了哪只基金？',
          '我买过哪只基金'
        ]) {
          const before = writes.length;
          await page.focus('#question');
          await page.type('#question', question);
          await page.click('#send');
          await page.waitForFunction(
            () =>
              !document.querySelector('#question').value &&
              !document.querySelector('#question').readOnly
          );
          assert.equal(writes.length, before + 1);
          assert.equal(writes.at(-1).question, question);
        }
        assert.deepEqual(portfolio, []);
        const before = writes.length;
        await page.focus('#question');
        await page.type('#question', '查一下我当前实际持仓');
        await page.click('#send');
        await page.waitForFunction(() => !document.querySelector('#question').value);
        assert.equal(writes.length, before);
        assert.deepEqual(portfolio, [{ question: '查一下我当前实际持仓' }]);
      }
      assert.deepEqual(unexpected, []);
      assert.deepEqual(faults, []);
      await context.close();
    }
  }
);

// These are the actual Workspace modules on the existing loopback Owner preview.
async function answerToolbarFixture(page, app) {
  const id = 'synthetic-answer-toolbar',
    scope = 'synthetic-answer-toolbar-owner',
    conversationPath = '/api/conversations/' + id,
    bodySha = 'a'.repeat(64),
    ref = 'WEB:' + 'b'.repeat(64) + ':1',
    target = { revision: 2, bodySha256: bodySha };
  const faults = [],
    writes = [],
    reads = [];
  const ratings = new Map([['ordinary', { ...target, version: 1, rating: 3 }]]);
  let failNextWrite = false;
  const ordinary =
    '## 可执行的结论\n\n先确认家庭现金缓冲，再决定每月追加投资。这里是合成示例，不是即时行情。\n\n第二步核对下月固定支出，保留应急金额。';
  const research =
    '## 来源与研究结果\n\n已核对一份合成原文 [[HEADLESS_CITATION]].\n\n' +
    Array.from(
      { length: 6 },
      (_, n) => '第 ' + (n + 1) + ' 项：保留正文、日期与证据之间的关系。'
    ).join('\n\n');
  const turn = (turnId, output, extra = {}) => ({
    id: turnId,
    runId: 'run-' + turnId,
    status: 'completed',
    phase: null,
    working: false,
    question: turnId === 'ordinary' ? '家庭现金怎样留？' : '请核对研究来源',
    effectiveResearchIntent: turnId === 'ordinary' ? 'direct' : 'research',
    researchDepth: 'auto',
    output: {
      answer: output,
      report: { text: output },
      publicationStatus: 'published',
      feedbackTarget: target,
      ...(extra.output ?? {})
    },
    answerReference: { conversationId: id, messageId: turnId, runId: 'run-' + turnId, ...target },
    ...Object.fromEntries(Object.entries(extra).filter(([key]) => key !== 'output'))
  });
  page.on('pageerror', (error) => faults.push(error.message));
  await page.setRequestInterception(true);
  page.on('request', async (request) => {
    const path = new URL(request.url()).pathname,
      method = request.method();
    const send = (body, status = 200) =>
      request.respond({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (method === 'GET' && path === '/api/workspace')
      return send({
        projectId: 'synthetic-project',
        mode: 'live-research',
        liveNotice: { freeform: true, connectivity: { linkedPdf: true } },
        capabilities: ['read-web-sources'],
        usageScope: scope,
        conversations: [{ id, title: '合成回答区' }],
        sources: [],
        turnPagination: true
      });
    if (method === 'GET' && path === conversationPath)
      return send({
        id,
        older: null,
        messages: [
          turn('ordinary', ordinary, {
            memoryCapture: {
              decision: 'explicit',
              status: 'saved',
              body: '合成偏好：先看结论。',
              id: '01234567-89ab-cdef-0123-456789abcdef',
              version: 1
            }
          }),
          turn('research', research.replace('HEADLESS_CITATION', ref), {
            deepProgress: { phase: 'delivered', originalsRead: 1 },
            output: {
              warning: '这里只使用明确日期的合成证据。',
              sources: [{ pdfPage: 2, text: '合成 PDF 原文' }]
            }
          })
        ]
      });
    const match =
      path.startsWith(conversationPath + '/messages/') &&
      /^([^/]+)\/(feedback|usage|sources|progress)$/.exec(
        path.slice((conversationPath + '/messages/').length)
      );
    if (match) {
      const [, messageId, part] = match;
      reads.push([method, messageId, part]);
      if (part === 'feedback') {
        const value = ratings.get(messageId) ?? { ...target, version: 0, rating: null };
        if (request.headers()['x-owner-timeline-workspace'] !== scope)
          return send({ error: 'wrong scope' }, 412);
        if (method === 'GET') return send(value);
        if (method === 'POST') {
          const body = JSON.parse(request.postData() ?? '{}');
          writes.push([messageId, body]);
          if (
            body.version !== value.version ||
            body.revision !== target.revision ||
            body.bodySha256 !== bodySha
          )
            return send({ error: 'stale' }, 409);
          const next = { ...target, version: value.version + 1, rating: body.rating };
          ratings.set(messageId, next);
          if (failNextWrite) {
            failNextWrite = false;
            return send({ error: 'response lost' }, 503);
          }
          return send(next);
        }
      }
      if (method === 'GET' && part === 'sources')
        return send({
          projectId: 'synthetic-project',
          conversationId: id,
          messageId,
          availability: messageId === 'research' ? 'available' : 'none',
          readSources:
            messageId === 'research'
              ? [
                  {
                    kind: 'web-original-excerpt',
                    id: 'fixture',
                    cited: true,
                    citationRef: ref,
                    text: '已读合成来源正文。',
                    url: 'https://example.com/source',
                    page: 1,
                    pages: 1
                  }
                ]
              : []
        });
      if (method === 'GET' && part === 'usage')
        return send({
          rows: [
            { ordinal: 1, state: 'reported', group: 1, tokens: { input: 12, output: 7, total: 19 } }
          ],
          groups: [
            {
              protocol: 'responses',
              tokens: { input: 12, output: 7, total: 19 },
              coverage: { input: 1, output: 1, total: 1 },
              reported: 1
            }
          ],
          reported: 1
        });
      if (method === 'GET' && part === 'progress')
        return send({
          status: 'available',
          execution: 'completed',
          researchIntent: messageId === 'research' ? 'research' : 'direct',
          steps: [{ label: '合成原始记录已读回' }],
          omitted: 0
        });
    }
    if (method === 'POST' && path.startsWith('/api/conversations/')) {
      writes.push(['unexpected', path]);
      return send({ error: 'UNEXPECTED_WRITE' }, 400);
    }
    return request.continue();
  });
  await page.goto(app.origin + '/preview/sign-in');
  await page.waitForSelector('[data-turn-id="ordinary"] .markdown-body', { visible: true });
  return {
    faults,
    writes,
    reads,
    ratings,
    target,
    failNext: () => {
      failNextWrite = true;
    }
  };
}

test(
  'answer toolbar keeps body, real source details and three-state feedback accessible on desktop and phone',
  { skip: !process.env.GUI_OWNER_PREVIEW_PUPPETEER, timeout: 60000 },
  async (t) => {
    const { launch } = await import(process.env.GUI_OWNER_PREVIEW_PUPPETEER);
    const app = await launchOwnerWorkspacePreview();
    t.after(() => app.close());
    const browser = await launch({
      executablePath: process.env.GUI_OWNER_PREVIEW_CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    t.after(() => browser.close());
    for (const width of [1280, 390, 320]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(6000);
      await page.setViewport({ width, height: 844, isMobile: width < 600 });
      const { faults, writes, reads, ratings, target, failNext } = await answerToolbarFixture(
        page,
        app
      );
      const turn = '[data-turn-id="ordinary"]',
        research = '[data-turn-id="research"]';
      const selector = (label) => turn + ' .answer-icon-control[aria-label="' + label + '"]';
      const scroll = async (sel) =>
        page.$eval(sel, (el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await scroll(turn + ' .turn-actions');
      await page.waitForFunction(
        (sel) => document.querySelector(sel)?.getAttribute('aria-pressed') === 'true',
        {},
        selector('一般')
      );
      assert.equal(
        await page.$eval(turn + ' .turn-response', (el) =>
          Boolean(el.querySelector(':scope > .research-progress'))
        ),
        false
      );
      assert.equal(
        await page.$eval(research + ' .turn-response', (el) =>
          Boolean(el.querySelector(':scope > .research-progress'))
        ),
        true
      );
      assert.ok(
        await page.$eval(
          turn + ' .workspace-memory-receipt',
          (el) =>
            el.dataset.status === 'saved' &&
            !!el.querySelector('svg') &&
            getComputedStyle(el).borderInlineStartWidth === '0px'
        )
      );
      for (const label of [
        '有帮助',
        '一般',
        '没帮助',
        '导出图片',
        '引用这条回答',
        '复用这个问题',
        '复制 Markdown',
        '下载 Markdown'
      ]) {
        assert.ok(
          await page.$eval(
            selector(label),
            (el) =>
              !!el.querySelector('svg[aria-hidden="true"]') &&
              el.title.length > 0 &&
              el.getBoundingClientRect().height >= (innerWidth <= 700 ? 44 : 36)
          ),
          label + ' ' + width
        );
      }
      // Every actual action remains within the reading pane at narrow widths.
      assert.ok(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth + 1 &&
            document.querySelector('#reading-pane').scrollWidth <=
              document.querySelector('#reading-pane').clientWidth + 1
        )
      );
      if (process.env.GUI_ANSWER_UI_SCREENSHOTS) {
        await page.screenshot({
          path: process.env.GUI_ANSWER_UI_SCREENSHOTS + '/after-' + width + '-ordinary.png'
        });
        await scroll(research + ' .turn-actions');
        await page.screenshot({
          path: process.env.GUI_ANSWER_UI_SCREENSHOTS + '/after-' + width + '-research.png'
        });
      }
      await scroll(turn + ' .turn-actions');
      await page.focus(selector('有帮助'));
      await page.keyboard.press('Space');
      await page.waitForFunction(
        (sel) => document.querySelector(sel)?.getAttribute('aria-pressed') === 'true',
        {},
        selector('有帮助')
      );
      assert.deepEqual(writes, [['ordinary', { ...target, version: 1, rating: 5 }]]);
      await page.click(selector('撤回评价'));
      await page.waitForFunction(
        (sel) =>
          document.querySelector(sel + ' .answer-feedback-status')?.textContent === '评价已撤回。',
        {},
        turn
      );
      failNext();
      await page.click(selector('没帮助'));
      await page.waitForFunction(
        (sel) =>
          document.querySelector(sel + ' .answer-feedback-status')?.textContent ===
          '保存结果未知，请重新读取评价。',
        {},
        turn
      );
      await page.click(turn + ' .answer-feedback-retry');
      await page.waitForFunction(
        (sel) => document.querySelector(sel)?.getAttribute('aria-pressed') === 'true',
        {},
        selector('没帮助')
      );
      assert.deepEqual(writes, [
        ['ordinary', { ...target, version: 1, rating: 5 }],
        ['ordinary', { ...target, version: 2, rating: null }],
        ['ordinary', { ...target, version: 3, rating: 1 }]
      ]);
      assert.equal(ratings.get('ordinary').rating, 1);
      await page.click(selector('复用这个问题'));
      assert.equal(await page.$eval('#question', (el) => el.value), '家庭现金怎样留？');
      await page.$eval('#question', (el) => {
        el.value = '';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await page.click(selector('引用这条回答'));
      assert.ok(await page.$eval('#composer', (el) => el.textContent.includes('本次仅引用')));
      await page.$eval('#composer', (el) =>
        [...el.querySelectorAll('button')].find((b) => b.textContent === '取消引用').click()
      );
      await page.click(turn + ' .answer-usage > summary');
      await page.waitForFunction(
        (sel) => document.querySelector(sel + ' .answer-usage')?.textContent.includes('输入 12'),
        {},
        turn
      );
      await page.click(turn + ' .answer-usage > summary');
      await page.click(research + ' .read-web-sources > summary');
      await page.waitForSelector(research + ' .web-source-excerpt', { visible: true });
      assert.ok(
        await page.$eval(
          research,
          (el) =>
            el.textContent.includes('这里只使用明确日期的合成证据。') &&
            el.querySelector('.inline-source')?.getAttribute('href') ===
              'https://example.com/source'
        )
      );
      assert.deepEqual(
        writes.map(([key]) => key),
        ['ordinary', 'ordinary', 'ordinary']
      );
      assert.ok(
        reads.some(
          ([method, id, part]) => method === 'GET' && id === 'research' && part === 'sources'
        )
      );
      assert.deepEqual(faults, []);
      await page.close();
    }
  }
);

test(
  'cross-conversation history returns to the exact previously selected chat without loading a different Workspace',
  { skip: !process.env.GUI_OWNER_PREVIEW_PUPPETEER, timeout: 60000 },
  async (t) => {
    const { readFile } = await import('node:fs/promises');
    const { launch } = await import(process.env.GUI_OWNER_PREVIEW_PUPPETEER);
    const app = await launchOwnerWorkspacePreview();
    t.after(() => app.close());
    const browser = await launch({
      executablePath: process.env.GUI_OWNER_PREVIEW_CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    t.after(() => browser.close());
    const a = 'a'.repeat(64),
      b = 'b'.repeat(64);
    const older = 'fixture-older',
      newest = 'fixture-newer',
      messageId = 'fixture-message';
    const question = '合成的历史问题';
    const original = {
      conversationId: older,
      messageId,
      submittedAt: '2026-12-01T01:00:00Z',
      question,
      status: 'completed',
      working: false,
      detailHref: '/api/conversations/' + older + '?turns=50&through=' + messageId,
      answerHref: '/api/conversations/' + older + '/messages/' + messageId + '/body'
    };
    for (const width of [390, 1280]) {
      const context = await browser.createBrowserContext();
      let blockedNewestRead;
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(6500);
        await page.setViewport({
          width,
          height: 844,
          isMobile: width === 390,
          hasTouch: width === 390
        });
        const reads = [],
          writes = [],
          faults = [];
        let scope = a;
        page.on('pageerror', (error) => faults.push(error.message));
        await page.setRequestInterception(true);
        page.on('request', async (request) => {
          const url = new URL(request.url()),
            path = url.pathname;
          if (url.origin !== app.origin) return request.abort();
          const binding = request.headers()['x-owner-timeline-workspace'];
          const send = (body, status = 200, headers = {}) =>
            request.respond({
              status,
              headers,
              contentType: 'application/json',
              body: JSON.stringify(body)
            });
          const file = async (path, contentType) =>
            request.respond({
              status: 200,
              contentType,
              body: await readFile(new URL(path, import.meta.url))
            });
          if (
            path === '/timeline' ||
            path === '/owner-timeline.css' ||
            path === '/owner-timeline.mjs'
          )
            return path === '/timeline'
              ? file('../src/gui/owner-timeline.html', 'text/html')
              : path.endsWith('.css')
                ? file('../src/gui/owner-timeline.css', 'text/css')
                : file('../dist/browser/owner-timeline.mjs', 'text/javascript');
          if (path === '/' && url.searchParams.has('timelineOriginal')) {
            if (url.searchParams.get('timelineOriginal') !== scope)
              return send({ error: 'OWNER_TIMELINE_WORKSPACE_CHANGED' }, 412);
            return file('../src/gui/index.html', 'text/html');
          }
          if (path === '/api/workspace')
            return send({
              projectId: 'synthetic-owner',
              usageScope: scope,
              mode: 'live-research',
              liveNotice: { freeform: true },
              capabilities: ['owner-timeline'],
              conversations: [
                { id: newest, title: '最近会话' },
                { id: older, title: '以前的会话' }
              ],
              sources: [],
              turnPagination: true
            });
          if (path === '/api/owner-timeline') {
            reads.push(binding);
            if (binding && binding !== scope)
              return send({ error: 'OWNER_TIMELINE_WORKSPACE_CHANGED' }, 412);
            return send({ items: [original], nextCursor: null }, 200, {
              'x-owner-timeline-workspace': scope
            });
          }
          if (path === '/api/conversations/' + older || path === '/api/conversations/' + newest) {
            if (path.endsWith(newest) && blockedNewestRead) {
              const hold = blockedNewestRead;
              hold.entered();
              await hold.wait;
            }
            if (binding && binding !== scope)
              return send({ error: 'OWNER_TIMELINE_WORKSPACE_CHANGED' }, 412);
            return send({
              id: path.endsWith(older) ? older : newest,
              older: null,
              messages: path.endsWith(older)
                ? [
                    {
                      id: messageId,
                      status: 'completed',
                      working: false,
                      question,
                      output: { answer: '合成回答' }
                    }
                  ]
                : []
            });
          }
          if (request.method() !== 'GET' && !path.startsWith('/api/auth/')) {
            writes.push(path);
            return path.endsWith('/messages')
              ? send({ error: 'FIXTURE_RECEIPT_UNAVAILABLE' }, 503)
              : send({ error: 'UNEXPECTED_WRITE' }, 405);
          }
          return request.continue();
        });
        await page.goto(app.origin + '/account/login');
        await page.type('#email', app.signIn.email);
        await page.type('#password', app.signIn.password);
        await page.click('#login button');
        await page.waitForSelector('#question:not([disabled])');
        if (
          (await page.$eval('#history-toggle', (e) => e.getAttribute('aria-expanded'))) !== 'true'
        )
          await page.click('#history-toggle');
        await page.locator('[data-conversation="' + older + '"]').click();
        const selected = async () => {
          await page.waitForFunction(
            (id) =>
              document
                .querySelector('[data-conversation="' + id + '"]')
                ?.getAttribute('aria-current') === 'true',
            {},
            older
          );
          await page.waitForSelector('[data-turn-id="' + messageId + '"]');
          await page.waitForSelector('#question:not([disabled])');
        };
        const timeline = async () => {
          if (
            (await page.$eval('#history-toggle', (e) => e.getAttribute('aria-expanded'))) !== 'true'
          )
            await page.click('#history-toggle');
          await page.click('#owner-timeline-link');
          await page.waitForSelector('#timeline-items > li');
        };
        await selected();
        // Browser Back/Forward must restore both the selected conversation and its
        // actual transcript, not just mutate the address of the unrelated chat.
        if (
          (await page.$eval('#history-toggle', (e) => e.getAttribute('aria-expanded'))) !== 'true'
        )
          await page.click('#history-toggle');
        await page.locator('[data-conversation="' + newest + '"]').click();
        await page.waitForFunction(
          (id) =>
            document
              .querySelector('[data-conversation="' + id + '"]')
              ?.getAttribute('aria-current') === 'true',
          {},
          newest
        );
        await page.waitForSelector('#question:not([disabled])');
        await page.goBack();
        await selected();
        await page.waitForFunction(
          (q) => document.querySelector('#transcript').textContent.includes(q),
          {},
          question
        );
        assert.equal(new URL(page.url()).hash, '#' + older);
        await page.goForward();
        await page.waitForFunction(
          (id) =>
            document
              .querySelector('[data-conversation="' + id + '"]')
              ?.getAttribute('aria-current') === 'true' &&
            !document.querySelector('#transcript').textContent.includes('合成的历史问题'),
          {},
          newest
        );
        assert.equal(new URL(page.url()).hash, '#' + newest);
        // Return to the older conversation for the already-qualified timeline roundtrip.
        await page.goBack();
        await selected();
        await page.waitForSelector('[data-turn-id="' + messageId + '"]');
        // A bare conversation anchor must not be replaced by the latest chat.
        await timeline();
        assert.equal(reads.at(-1), a);
        const back = '/?timelineOriginal=' + a + '#' + older;
        assert.equal(await page.$eval('#timeline-return', (e) => e.getAttribute('href')), back);
        await page.click('#timeline-return');
        await selected();
        assert.equal(page.url(), app.origin + back);
        // Opening an exact message preserves that deeper anchor after another round trip.
        await timeline();
        await page.click('.timeline-original');
        await selected();
        await page.waitForSelector('[data-turn-id="' + messageId + '"]');
        await timeline();
        const pinned = back + '~' + messageId;
        assert.equal(await page.$eval('#timeline-return', (e) => e.getAttribute('href')), pinned);
        await page.click('#timeline-return');
        await selected();
        await page.waitForSelector('[data-turn-id="' + messageId + '"]');
        await page.waitForSelector('#question:not([disabled])');
        assert.equal(page.url(), app.origin + pinned);
        // A stale original Workspace must clear the return target; a refresh
        // obtains the new authorized timeline but never the old conversation.
        const stale = '/timeline#return=' + older + '&workspace=' + a;
        scope = b;
        const staleUrl = app.origin + stale;
        const readsBeforeStale = reads.length;
        try {
          await page.goto(staleUrl);
        } catch (error) {
          // The actual page can replace the stale address before Chrome settles
          // this navigation. No other navigation or browser error is accepted.
          if (!(error instanceof Error) || error.message !== 'net::ERR_ABORTED at ' + staleUrl)
            throw error;
        }
        await page.waitForFunction(() => {
          const status = document.querySelector('#timeline-status');
          return (
            location.pathname === '/timeline' &&
            location.hash === '#workspace-changed' &&
            !!status?.getClientRects().length &&
            status.textContent.includes('工作台已切换')
          );
        });
        assert.equal(page.url(), app.origin + '/timeline#workspace-changed');
        assert.deepEqual(reads.slice(readsBeforeStale), [a]);
        assert.equal(await page.$eval('#timeline-return', (e) => e.getAttribute('href')), '/');
        assert.equal((await page.$$('#timeline-items > li')).length, 0);
        await page.click('#timeline-reset');
        await page.waitForSelector('#timeline-items > li');
        assert.equal(reads.at(-1), undefined);
        assert.equal(await page.$eval('#timeline-return', (e) => e.getAttribute('href')), '/');
        // Do not accept arbitrary URLs, even if an attacker crafts a fragment.
        await page.goto(app.origin + '/timeline#return=https://untrusted.example/&workspace=' + b);
        await page.reload();
        await page.waitForSelector('#timeline-items > li');
        assert.equal(await page.$eval('#timeline-return', (e) => e.getAttribute('href')), '/');
        assert.deepEqual(writes, []);
        // A failed submission leaves an unknown original request. Browser
        // history must not select another conversation or silently dispatch it.
        await page.goto(app.origin + '/');
        await page.waitForSelector('#question:not([disabled])');
        if (
          (await page.$eval('#history-toggle', (e) => e.getAttribute('aria-expanded'))) !== 'true'
        )
          await page.click('#history-toggle');
        await page.locator('[data-conversation="' + older + '"]').click();
        await selected();
        await page.waitForSelector('[data-turn-id="' + messageId + '"]');
        await page.waitForSelector('#question:not([disabled])');
        if (
          (await page.$eval('#history-toggle', (e) => e.getAttribute('aria-expanded'))) !== 'true'
        )
          await page.click('#history-toggle');
        let release, enter;
        const entered = new Promise((resolve) => {
          enter = resolve;
        });
        const wait = new Promise((resolve) => {
          release = resolve;
        });
        blockedNewestRead = { entered: enter, wait, release };
        await page.locator('[data-conversation="' + newest + '"]').click();
        await entered;
        await page.waitForFunction(
          (id) =>
            document
              .querySelector('[data-conversation="' + id + '"]')
              ?.getAttribute('aria-current') === 'true',
          {},
          newest
        );
        // Selection can be visible before its authoritative GET settles. The
        // textarea itself is still editable; Enter is deliberately a no-op
        // while loading. Reproduce the old fixture's readiness race, then use
        // the real interactive send boundary, rather than extending a timeout.
        await page.waitForSelector('#question:not([disabled])');
        await page.waitForSelector('#transcript[aria-busy="true"]');
        await page.type('#question', '合成的结果未知问题');
        assert.equal(await page.$eval('#send', (e) => e.disabled), true);
        await page.keyboard.press('Enter');
        assert.deepEqual(writes, []);
        blockedNewestRead = undefined;
        release();
        await page.waitForSelector('#transcript[aria-busy="false"]');
        assert.equal(await page.$eval('#question', (e) => e.value), '合成的结果未知问题');
        await page.waitForSelector('#send:not([disabled])');
        await page.focus('#question');
        await page.keyboard.press('Enter');
        await page.waitForFunction(
          () =>
            document.querySelector('#send').dataset.retry === 'true' &&
            !document.querySelector('#send').disabled
        );
        await page.evaluate(() => {
          const events = [];
          window.addEventListener('hashchange', (event) => events.push(new URL(event.newURL).hash));
          window.fixtureNavigationEvents = events;
        });
        await page.goBack();
        await page.waitForFunction(
          (target, current) =>
            window.fixtureNavigationEvents.includes('#' + target) &&
            location.hash === '#' + current,
          {},
          older,
          newest
        );
        assert.equal(
          await page.$eval('[data-conversation="' + newest + '"]', (e) =>
            e.getAttribute('aria-current')
          ),
          'true'
        );
        assert.equal(await page.$eval('#send', (e) => e.dataset.retry), 'true');
        assert.equal(await page.$eval('#question', (e) => e.value), '合成的结果未知问题');
        assert.deepEqual(writes, ['/api/conversations/' + newest + '/messages']);
        assert.deepEqual(faults, []);
      } finally {
        blockedNewestRead?.release();
        await context.close();
      }
    }
  }
);
