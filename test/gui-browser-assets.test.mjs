import assert from 'node:assert/strict';
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startLocalGui } from '../src/gui-host/server.mts';
import { browserAssetUrl, readBrowserAsset } from '../src/gui-host/browser-assets.mts';
import test from 'node:test';
import * as brand from '../dist/browser/brand-mark.mjs';
import * as brandType from '../src/gui/brand-mark.mts';
import * as image from '../dist/browser/answer-image.mjs';
import * as imageType from '../src/gui/answer-image.mts';
import * as markdown from '../dist/browser/markdown.mjs';
import * as markdownType from '../src/gui/markdown.mts';
import { markdownCitationRefs as neutralRefs } from '../src/markdown/markdown-citations.mts';
import {
  projectMemoryActionCard,
  memoryActionCard,
  projectScheduleActionCard,
  scheduleActionCard
} from '../src/actions/workspace-card.mts';
import * as browserCard from '../dist/browser/workspace-card.mjs';
import * as portfolioIntent from '../src/finance/portfolio-intent.mts';
import * as browserPortfolioIntent from '../dist/browser/portfolio-intent.mjs';
import {
  assertBrowserAssetCurrent,
  browserOnlyTypeSources,
  browserOutput,
  renderBrowserAsset,
  verifyBrowserAssets
} from '../scripts/browser-assets.mjs';

function guiFile(name) {
  return new URL('../src/gui/' + name, import.meta.url);
}

test('only browser-only authors are excluded; compiled output matches every named source', async () => {
  await verifyBrowserAssets();
  assert.deepEqual([...browserOnlyTypeSources].map((path) => path.split(/[\\/]/).at(-1)).sort(), [
    'answer-controls.mts',
    'answer-feedback.mts',
    'answer-image.mts',
    'answer-sources.mts',
    'brand-mark.mts',
    'clarification.mts',
    'financial-chart-view.mts',
    'guest.mts',
    'gui.mts',
    'home-recommendations.mts',
    'household-entry.mts',
    'household-finance.mts',
    'household-funds.mts',
    'login-native.mts',
    'login.mts',
    'owner-memory.mts',
    'owner-timeline.mts',
    'planning-panel.mts',
    'public-pdf-navigation.mts',
    'request-usage.mts',
    'retirement-progress-example.mts',
    'retirement-progress-panel.mts',
    'saved-research.mts',
    'schedule-management-page.mts',
    'workspace-action-card.mts'
  ]);
  for (const name of [
    'answer-controls',
    'answer-feedback',
    'answer-image',
    'answer-sources',
    'brand-mark',
    'clarification',
    'financial-chart-view',
    'guest',
    'home-recommendations',
    'household-entry',
    'household-finance',
    'household-funds',
    'retirement-progress-example',
    'retirement-progress-panel',
    'gui',
    'login',
    'login-native',
    'markdown',
    'owner-memory',
    'owner-timeline',
    'request-usage',
    'saved-research',
    'schedule-management-page',
    'planning-panel',
    'portfolio-intent',
    'public-pdf-navigation',
    'workspace-action-card'
  ]) {
    const accountAsset = name === 'login' || name === 'login-native';
    const source = await readFile(
      guiFile(
        accountAsset
          ? '../account-ui/' + name + '.mts'
          : name === 'portfolio-intent'
            ? '../finance/portfolio-intent.mts'
            : name + '.mts'
      ),
      'utf8'
    );
    const obsolete =
      name === 'guest'
        ? '../guest-ui/guest.mjs'
        : accountAsset
          ? '../account-ui/' + name + '.mjs'
          : name + '.mjs';
    await assert.rejects(access(guiFile(obsolete)), { code: 'ENOENT' });
    const output = new URL(name + '.mjs', browserOutput);
    assert.equal(browserAssetUrl(name + '.mjs').href, output.href);
    const asset = await readFile(output, 'utf8');
    assert.equal(asset, renderBrowserAsset(name, source));
    assert.throws(
      () => assertBrowserAssetCurrent(name, source, asset + '\n'),
      /Stale browser asset/
    );
  }
  assert.throws(() => renderBrowserAsset('unknown', ''), /Unknown typed browser asset/);
  await assert.rejects(access(guiFile('portfolio-intent.mts')), { code: 'ENOENT' });
  await assert.rejects(access(new URL('../dist/src/gui/portfolio-intent.mts', import.meta.url)), {
    code: 'ENOENT'
  });
  assert.equal(
    await readFile(new URL('../dist/src/finance/portfolio-intent.mts', import.meta.url), 'utf8'),
    await readFile(guiFile('../finance/portfolio-intent.mts'), 'utf8')
  );
  const gui = await readFile(new URL('gui.mjs', browserOutput), 'utf8');
  assert.match(gui, /from ['"]\.\/portfolio-intent\.mjs['"]/);
  assert.doesNotMatch(gui, /from ['"]\.\.\/finance\/portfolio-intent/);
  for (const question of [
    '我以前买过什么',
    '我的实际持仓',
    '请记住我买了虚构基金',
    '请记住我喜欢虚构基金',
    '我买了什么基金并查看持仓'
  ])
    for (const key of [
      'privateHoldingIntent',
      'explicitInvestmentMemory',
      'selfReportPurchaseQuestion',
      'mixedInvestmentIntent'
    ])
      assert.equal(
        browserPortfolioIntent[key](question),
        portfolioIntent[key](question),
        key + ': ' + question
      );
});

test('release verification rejects stale and missing browser build files', async (t) => {
  await mkdir('test-output', { recursive: true });
  const folder = await mkdtemp(resolve('test-output/browser-assets-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const output = pathToFileURL(folder + '/');
  await cp(browserOutput, output, { recursive: true });
  await verifyBrowserAssets(output);
  const unexpected = new URL('old-gui.mjs', output);
  await writeFile(unexpected, '// obsolete');
  await assert.rejects(verifyBrowserAssets(output), /Unexpected browser build file/);
  await rm(unexpected);
  const generated = new URL('gui.mjs', output);
  await writeFile(generated, 'stale');
  await assert.rejects(verifyBrowserAssets(output), /Stale browser asset gui/);
  await rm(generated);
  await assert.rejects(
    verifyBrowserAssets(output),
    /Missing browser asset.*gui\.mjs.*npm run build/
  );
  await assert.rejects(
    readBrowserAsset('not-built.mjs'),
    /Missing browser build asset.*npm run build/
  );
  assert.throws(() => browserAssetUrl('../gui.mjs'), /Invalid browser build asset/);
});

test('Workspace serves exact built GUI and financial chart bytes over their normal URLs', async (t) => {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/browser-workspace-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const workspace = await startLocalGui({ projectDir });
  t.after(() => workspace.close());
  for (const path of [
    '/saved-research',
    '/saved-research.mjs',
    '/api/saved-research',
    '/timeline',
    '/owner-timeline.css',
    '/owner-timeline.mjs',
    '/api/owner-timeline'
  ])
    assert.equal((await fetch(workspace.origin + path)).status, 404, path);
  for (const file of [
    'gui.mjs',
    'answer-sources.mjs',
    'financial-chart-view.mjs',
    'portfolio-intent.mjs',
    'markdown-citations.mjs',
    'workspace-card.mjs',
    'workspace-action-card.mjs',
    'retirement-progress-example.mjs',
    'retirement-progress-panel.mjs',
    'vendor/marked-16.4.2.mjs'
  ]) {
    const response = await fetch(workspace.origin + '/' + file);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /javascript/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readBrowserAsset(file));
  }
});

test('versioned memory presentation is the same server and browser projection; no invented success', () => {
  const id = '01234567-89ab-cdef-0123-456789abcdef';
  const receipt = { decision: 'explicit', status: 'saved', id, version: 2, body: '合成偏好' };
  const saved = projectMemoryActionCard(receipt);
  assert.deepEqual(saved, {
    schemaVersion: 'workspace-action-card@1',
    type: 'memory-update',
    status: 'succeeded',
    object: { type: 'owner-memory', id },
    decision: 'explicit',
    body: receipt.body,
    receipt: { id, version: 2 }
  });
  assert.deepEqual(browserCard.projectMemoryActionCard(receipt), saved);
  assert.deepEqual(memoryActionCard(receipt, [saved]), saved);
  assert.deepEqual(
    memoryActionCard(receipt, [
      { status: saved.status, ...saved, receipt: { version: saved.receipt.version, id } }
    ]),
    saved
  );
  assert.equal(memoryActionCard(receipt, [{ ...saved, unrelated: true }]).status, 'unknown');
  assert.deepEqual(memoryActionCard(receipt), saved, 'legacy host is supported');
  assert.equal(
    memoryActionCard(receipt, [{ ...saved, receipt: { id, version: 3 } }]).status,
    'unknown'
  );
  assert.equal(
    memoryActionCard(receipt, [{ ...saved, schemaVersion: 'workspace-action-card@2' }]).status,
    'unknown'
  );
  assert.equal(projectMemoryActionCard({ ...receipt, id: undefined }).status, 'unknown');
  assert.equal(projectMemoryActionCard({ ...receipt, version: 0 }).status, 'unknown');
  assert.equal(
    projectMemoryActionCard({ decision: 'explicit', status: 'not-saved' }).status,
    'unknown'
  );
  assert.equal(projectMemoryActionCard({ status: 'saved', body: receipt.body }), undefined);
  const suggestion = {
    decision: 'suggested',
    status: 'confirmation-required',
    body: '合成建议',
    callId: 'original-call'
  };
  assert.equal(projectMemoryActionCard(suggestion).status, 'awaiting-confirmation');
  assert.equal(projectMemoryActionCard(suggestion).actionId, 'original-call');
  assert.equal(projectMemoryActionCard({ ...suggestion, callId: '' }).status, 'unknown');
  for (const disposition of ['deleted', 'disabled', 'changed']) {
    const card = projectMemoryActionCard({ decision: 'explicit', status: disposition });
    assert.equal(card.status, 'failed');
    assert.equal(card.disposition, disposition);
    assert.ok(!Object.hasOwn(card, 'receipt'));
  }
});

test('schedule action cards distinguish the original proposal, confirmation, and saved Watch row', () => {
  const requestId = 'w' + '1'.repeat(24);
  const draft = {
    kind: 'draft',
    question: '合成研究',
    localTime: '09:00',
    requestId,
    status: 'draft',
    compilation: 'compiled',
    compiledPrompt: '合成执行提示'
  };
  const awaiting = projectScheduleActionCard(draft);
  assert.deepEqual(awaiting, {
    schemaVersion: 'workspace-action-card@1',
    type: 'schedule-create',
    status: 'awaiting-confirmation',
    object: { type: 'scheduled-task' },
    actionId: requestId
  });
  assert.deepEqual(browserCard.projectScheduleActionCard(draft), awaiting);
  assert.deepEqual(scheduleActionCard(draft, [awaiting]), awaiting);
  assert.deepEqual(
    scheduleActionCard(draft, [{ status: 'awaiting-confirmation', ...awaiting }]),
    awaiting
  );
  assert.equal(
    scheduleActionCard(draft, [{ ...awaiting, receipt: { id: requestId } }]).status,
    'unknown'
  );
  assert.equal(projectScheduleActionCard({ ...draft, compilation: 'pending' }).status, 'proposed');
  assert.equal(
    projectScheduleActionCard({ kind: 'clarification', missing: 'time', requestId }).status,
    'proposed'
  );
  assert.equal(
    projectScheduleActionCard({ ...draft, compilation: 'unconfirmed' }).status,
    'awaiting-confirmation'
  );
  assert.equal(projectScheduleActionCard({ ...draft, status: 'unknown' }).status, 'unknown');
  assert.equal(projectScheduleActionCard({ ...draft, status: 'saved' }).status, 'unknown');
  const saved = projectScheduleActionCard({ ...draft, status: 'saved', enabled: false });
  assert.deepEqual(saved, {
    ...awaiting,
    status: 'succeeded',
    object: { type: 'scheduled-task', id: requestId },
    receipt: { id: requestId }
  });
  assert.equal(scheduleActionCard(draft, [saved]).status, 'unknown');
  assert.equal(projectScheduleActionCard({ ...draft, requestId: 'fake' }), undefined);
  const memory = { decision: 'explicit', status: 'not-saved' };
  const memoryCard = projectMemoryActionCard(memory);
  assert.deepEqual(memoryActionCard(memory, [awaiting, memoryCard]), memoryCard);
  assert.deepEqual(scheduleActionCard(draft, [awaiting, memoryCard]), awaiting);
});

test('generated modules keep the brand, image, and Markdown JavaScript public exports', () => {
  assert.deepEqual(Object.keys(brand), Object.keys(brandType));
  assert.deepEqual(brand.brandPaths, brandType.brandPaths);
  assert.equal(brand.brandViewBox, brandType.brandViewBox);
  assert.equal(brand.drawBrandMark.length, brandType.drawBrandMark.length);
  assert.deepEqual(Object.keys(image), Object.keys(imageType));
  assert.deepEqual(Object.keys(image), [
    'answerImageBlocks',
    'downloadAnswerImage',
    'wrapAnswerImageText'
  ]);
  for (const k of Object.keys(image)) assert.equal(image[k].length, imageType[k].length);
  const text = '甲👩‍💻乙\n\n丙';
  const graphemes = (v) => [...new Intl.Segmenter().segment(v)].length;
  assert.deepEqual(image.wrapAnswerImageText(text, 1, graphemes), ['甲', '👩‍💻', '乙', '', '丙']);
});

test('server and browser use the same pinned GFM citation identity projection', () => {
  assert.deepEqual(Object.keys(markdown), [
    'dailyBriefMarkdown',
    'markdownCitationRefs',
    'renderMarkdown'
  ]);
  assert.deepEqual(Object.keys(markdown), Object.keys(markdownType));
  assert.equal(markdownType.renderMarkdown.length, markdown.renderMarkdown.length);
  assert.equal(markdownType.markdownCitationRefs, neutralRefs);
  const paragraph = 'WEB:' + '1'.repeat(64) + ':10';
  const input = '没有提供上期简报。合成公告。[[' + paragraph + ']][[TOOL:internal]]';
  assert.equal(markdown.dailyBriefMarkdown(input), '合成公告。[[' + paragraph + ']]');
  assert.equal(markdown.dailyBriefMarkdown(input), markdownType.dailyBriefMarkdown(input));
  const cell = 'PDF:web-pdf-cell:sha256:' + 'a'.repeat(64);
  const code = 'PDF:web-pdf-page:sha256:' + '2'.repeat(64);
  const markdownInput =
    'claim [[' +
    paragraph +
    ']]\n\n| Marker |\n| --- |\n| [[' +
    cell +
    ']] |\n\n' +
    String.fromCharCode(96) +
    '[[' +
    code +
    ']]' +
    String.fromCharCode(96);
  assert.deepEqual([...markdown.markdownCitationRefs(markdownInput)], [paragraph, cell]);
  const mixed =
    markdownInput +
    '\n\nagain [[' +
    paragraph +
    ']] and [[WEB:nope:1]]\n\n' +
    '[link](https://example.invalid/[[' +
    code +
    ']])\n\n' +
    '```' +
    '\n[[' +
    code +
    ']]\n' +
    '```';
  assert.deepEqual([...neutralRefs(mixed)], [paragraph, cell]);
  assert.deepEqual([...markdown.markdownCitationRefs(mixed)], [paragraph, cell]);
  assert.deepEqual(
    markdown.markdownCitationRefs(markdownInput),
    markdownType.markdownCitationRefs(markdownInput)
  );
});
