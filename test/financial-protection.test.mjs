import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createResearchProject } from '../src/research-project/project.mts';
import { reviewPolicy, policyBook } from '../src/finance/planning/policy.mts';
import { surrender } from '../src/finance/planning/surrender.mts';
import { protection } from '../src/finance/planning/protection.mts';
import { capitalCalls } from '../src/finance/planning/capital-calls.mts';
import { goalRisk } from '../src/finance/planning/goal-risk.mts';
import * as sample from '../fixtures/protection/examples.mjs';

async function temporary(t) {
  await mkdir('test-output', { recursive: true });
  const dir = await mkdtemp(resolve('test-output/protection-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
function cli(name, ...args) {
  return spawnSync(process.execPath, ['src/finance/planning/' + name + '-cli.mts', ...args], {
    encoding: 'utf8'
  });
}
const write = (path, input) => writeFile(path, JSON.stringify(input), { mode: 0o600 });

test('policy fields retain physical pages and document digest, conflicts and scans require manual verification', () => {
  const raw = sample.policy(),
    card = reviewPolicy(raw);
  assert.equal(card.status, 'ready');
  assert.equal(card.evidence.length, 10);
  assert.ok(card.evidence.every((e) => e.document === card.document));
  assert.equal(card.evidence.find((e) => e.field === 'premiumCents').page, 2);
  raw.pages.push('beneficiary: member-A\nhealth: sensitive-synthetic-data');
  assert.deepEqual(reviewPolicy(raw).issues, ['beneficiary:conflict']);
  raw.corrections = [{ field: 'beneficiary', page: 3, value: 'member-D' }];
  const fixed = reviewPolicy(raw);
  assert.notEqual(fixed.document, card.document);
  assert.equal(fixed.fields.beneficiary, 'member-D');
  assert.equal(fixed.evidence.find((e) => e.field === 'beneficiary').method, 'manual');
  assert.doesNotMatch(JSON.stringify(fixed), /sensitive-synthetic-data/);
  raw.pages[1] = null;
  const scan = reviewPolicy(raw);
  assert.deepEqual(scan.manualPages, [2]);
  assert.ok(scan.issues.includes('frequency:manual-review'));
  raw.suggestions = [{ field: 'currency', page: 1, value: 'USD' }];
  assert.ok(reviewPolicy(raw).issues.includes('currency:conflict'));
});
test('policy decisions survive a cold reopen and a correction replaces each period without dispatch', async (t) => {
  const dir = await temporary(t);
  const book = () => policyBook(dir, 'owner-A');
  const raw = sample.policy();
  raw.pages[0] += '\nhealth: synthetic-sensitive-sentinel';
  const draft = await book().propose('first', raw);
  assert.equal(book().read(raw.policy), null);
  const accept = (d) => book().decide({ id: d.id, revision: d.revision, choice: 'confirm' });
  await assert.rejects(accept({ ...draft, revision: 'forged' }));
  const first = await accept(draft);
  assert.equal(first.state, 'executed');
  await accept(draft);
  assert.deepEqual(
    book()
      .read(raw.policy)
      .calendar.map((e) => e.due),
    ['2026-01-31', '2026-02-28', '2026-03-31']
  );
  assert.equal(policyBook(dir, 'owner-B').read(raw.policy), null);
  raw.previous = first.result.version;
  raw.corrections = [{ field: 'premiumCents', page: 2, value: '90000' }];
  raw.reminderReview = true;
  const a = await book().propose('correct', raw);
  const b = await book().propose('competing', raw);
  await accept(a);
  assert.equal((await accept(b)).state, 'failed');
  const value = book().read(raw.policy);
  assert.equal(value.calendar.length, 3);
  assert.ok(
    value.calendar.every(
      (e) => e.cents === 90000 && e.reminder === 'requires-separate-confirmation'
    )
  );
  assert.equal(value.deliveries, 0);
  for (const name of await readdir(dir, { recursive: true }))
    if (name.endsWith('.json'))
      assert.doesNotMatch(await readFile(join(dir, name), 'utf8'), /synthetic-sensitive-sentinel/);
});
test('private CLI accepts an explicit confirmation only and cancelled policies never reach the calendar', async (t) => {
  const dir = await temporary(t),
    file = join(dir, 'input.json');
  async function run(input) {
    await write(file, input);
    const r = cli('policy', dir, file);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  }
  for (const choice of ['cancel', 'confirm']) {
    const preview = await run({ action: 'preview', id: choice, input: sample.policy() });
    await run({ action: 'decide', choice, id: choice, revision: preview.revision });
    const view = await run({ action: 'calendar', policy: 'term-1' });
    if (choice === 'cancel') assert.equal(view, null);
    else assert.equal(view.calendar.length, 3);
  }
});
test('ACT/365 uses dated cash flows, separate illustrated values and no death benefit', () => {
  const raw = sample.surrender();
  const r = surrender(raw);
  assert.deepEqual(r.excludedDeath, ['row-3']);
  const [guaranteed, illustrated] = r.scenarios;
  assert.ok(Math.abs(guaranteed.xirr.annualRate - 0.05) < 1e-12);
  assert.ok(Math.abs(illustrated.xirr.annualRate - 0.1) < 1e-12);
  assert.equal(guaranteed.payback, '2027-01-01');
  assert.equal(guaranteed.evidence[1].page, 3);
  raw.rows[1].cents = 0;
  assert.equal(surrender(raw).scenarios[0].xirr.status, 'no-root');
  raw.rows.push(
    { ...raw.rows[1], id: 'interim', kind: 'survival', date: '2026-03-01', cents: 1200000 },
    { ...raw.rows[0], id: 'second', date: '2026-04-30' }
  );
  assert.equal(surrender(raw).scenarios[0].xirr.status, 'multiple-root-risk');
  delete raw.rows[0].currency;
  delete raw.rows[1].date;
  assert.deepEqual(surrender(raw).scenarios[0].issues, [
    'row-0:missing-currency',
    'row-1:missing-date'
  ]);
});
test('alternative family risks exclude paid loans, education money, expired cover and reimbursement ceilings', () => {
  const raw = sample.protection();
  const [survivor, recovery, care] = protection(raw);
  assert.equal(survivor.gapCents, 300000);
  assert.equal(survivor.timeline[0].mortgageCents, 0);
  assert.equal(recovery.gapCents, null);
  assert.equal(recovery.knownGapCents, 1700000);
  assert.deepEqual(recovery.pending, ['recovery-lump']);
  assert.equal(care.gapCents, 1500000);
  assert.deepEqual(
    care.timeline.map((m) => m.benefitCents),
    [100000, 100000, 0]
  );
  assert.equal(care.timeline[2].caregiverLossCents, 200000);
  raw.benefits[0].evidence = null;
  assert.equal(protection(raw)[0].gapCents, null);
  raw.assets.push(raw.assets[0]);
  assert.throws(() => protection(raw));
});
test('capital commitment reconciles revised notices, pending distributions and confirmed payments', () => {
  const raw = sample.calls(),
    v = capitalCalls(raw);
  assert.deepEqual(
    [v.remainingCents, v.calledCents, v.uncalledCents],
    [40000000, 10000000, 30000000]
  );
  assert.equal(v.forecast[1].cumulativeNetCents, -2000000);
  assert.equal(v.reminderCandidates.length, 1);
  assert.equal(v.reminderCandidates[0].revision, 2);
  assert.equal(v.navStatus, 'stale');
  assert.equal(v.distributedCents, 0);
  raw.payments.push({
    id: 'paid-2',
    notice: 'call-1',
    date: raw.asOf,
    cents: 10000000,
    source: 'receipt',
    confirmed: true
  });
  const paid = capitalCalls(raw);
  assert.deepEqual(
    [paid.remainingCents, paid.calledCents, paid.uncalledCents],
    [30000000, 0, 30000000]
  );
  assert.deepEqual(paid.reminderCandidates, []);
  raw.payments[1].cents++;
  assert.throws(() => capitalCalls(raw));
});
test('look-through exposure reconciles to statement, while only dedicated available assets change a goal', async () => {
  const raw = await sample.risk();
  const r = await goalRisk(raw, sample.holdings);
  assert.equal(r.total.totalValueCents, 220000);
  const stress = r.total.comparisons[0];
  assert.equal(stress.knownImpactCents, -44000);
  assert.equal(stress.contributions.find((e) => e.assetId === 'SHARED').valueCents, 190000);
  assert.equal(r.comparison.value, 10000);
  assert.equal(r.targets[0].scenarios[0].postGapCents, 28000);
  assert.equal(r.targets[0].scenarios[0].delayMonths, 3);
  assert.equal(r.targets[1].scenarios[0].gapChangeCents, 0);
  assert.equal(r.accounts[1].frozen, true);
  raw.accounts[0].available = null;
  assert.equal((await goalRisk(raw, sample.holdings)).targets[0].scenarios[0].gapChangeCents, 0);
  raw.purpose = 'trade-today';
  await assert.rejects(goalRisk(raw, sample.holdings));
});
test('unknown currencies, late disclosure, ambiguous share class and absent holdings are not filled in', async () => {
  const raw = await sample.risk();
  raw.compositions[1].disclosed = '2030-02-01';
  raw.factors[1].currency = 'EUR';
  const partial = await goalRisk(raw, sample.holdings);
  assert.deepEqual(partial.unconverted, ['OTHER']);
  assert.equal(partial.comparison, null);
  assert.equal(partial.targets[0].scenarios[0].postGapCents, null);
  assert.equal(partial.total.comparisons[0].portfolioImpactCents, null);
  const selected = await sample.holdings();
  selected.identities.push({ ...selected.identities[0], share: 'C' });
  assert.deepEqual((await goalRisk(raw, async () => selected)).unresolved, ['000001']);
  raw.version = null;
  const result = await goalRisk(raw, () => assert.fail('no portfolio admission'));
  assert.equal(result.mode, 'goals-only');
  assert.equal(result.total, undefined);
});
test('missing valuations keep each requested goal scenario distinct from confirmed zero holdings', async () => {
  const raw = await sample.risk();
  const snapshot = await sample.holdings();
  const { digest, inspectPortfolioInput } = await import('../src/portfolio-ledger/model.mts');
  async function review(input) {
    const normalized = inspectPortfolioInput(input).input;
    const versionId = 'portfolio:' + digest(normalized);
    return goalRisk({ ...raw, version: versionId }, async () => ({
      ...snapshot,
      input: normalized,
      versionId
    }));
  }
  const missing = structuredClone(snapshot.input);
  for (const account of missing.accounts) {
    for (const p of account.positions) p.valueCents = null;
    account.declaredTotalCents = null;
  }
  const uncertain = await review(missing);
  assert.equal(uncertain.total, null);
  const [education, retirement] = uncertain.targets;
  assert.equal(education.baselineGapCents, null);
  assert.deepEqual(education.scenarios, [
    { id: 'stress', postGapCents: null, delayMonths: null, gapChangeCents: null }
  ]);
  assert.deepEqual(retirement.scenarios, [
    { id: 'stress', postGapCents: 80000, delayMonths: null, gapChangeCents: 0 }
  ]);
  const empty = structuredClone(snapshot.input);
  for (const account of empty.accounts) {
    account.positions = [];
    account.declaredTotalCents = 0;
  }
  const confirmed = await review(empty);
  assert.equal(confirmed.targets[0].baselineGapCents, 140000);
  assert.deepEqual(confirmed.targets[0].scenarios, [
    { id: 'stress', postGapCents: 140000, delayMonths: 14, gapChangeCents: 0 }
  ]);
  raw.scenarios.push(raw.scenarios[0]);
  await assert.rejects(review(missing), /INVALID_PORTFOLIO_SCENARIOS/);
});
test('market mismatches and incomplete statements never yield a whole portfolio estimate', async () => {
  const raw = await sample.risk();
  raw.compositions[0].market = 'SSE';
  const mismatch = await goalRisk(raw, sample.holdings);
  assert.deepEqual(mismatch.unresolved, ['000001']);
  assert.equal(mismatch.total.comparisons[0].portfolioImpactCents, null);
  const partial = await sample.holdings();
  partial.input.accounts[0].positions[0].navDate = null;
  const result = await goalRisk(await sample.risk(), async () => partial);
  assert.equal(result.coverage, 'known-only');
  assert.equal(result.total.totalValueCents, null);
  assert.equal(result.total.knownValueCents, 120000);
  assert.equal(result.total.comparisons[0].status, 'partial');
  assert.equal(result.total.comparisons[0].postScenarioTotalCents, null);
  assert.equal(result.accounts[0].report.comparisons[0].portfolioImpactCents, null);
  assert.equal(result.targets[0].baselineGapCents, null);
});
test('goal risk CLI rechecks a real project grant before reading confirmed versions', async (t) => {
  const root = await temporary(t),
    directory = join(root, 'project'),
    file = join(root, 'request.json');
  const { projectId } = await createResearchProject({
    directory,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'synthetic' },
      capabilities: ['report']
    }
  });
  const { identities, input } = await sample.holdings();
  const store = join(root, 'store'),
    paths = join(root, 'identity.json');
  const grant = join(root, 'portfolio-' + projectId + '.json');
  await write(paths, identities);
  await write(file, await sample.risk());
  const { createPortfolioLedger } = await import('../src/portfolio-ledger/store.mts');
  const ownerId = 'local-os:' + process.getuid(),
    workspaceId = 'portfolio-local',
    owner = {};
  const ledger = createPortfolioLedger({
    directory: store,
    ownerId,
    workspaceId,
    authorize: (ctx) =>
      ctx === owner ? { kind: 'owner', ownerId, workspaceId, portfolioAccess: true } : null
  });
  const d = await ledger.prepare(owner, input);
  const keys = { draftId: d.draftId, inputSha256: d.inputSha256 };
  // These two actual CLI entry points need Project metadata, not a task executor.
  // Run the ordinary grant and risk operations in a fresh process with the
  // write/dispatch graph unavailable, rather than testing a mocked reader.
  const guard =
    'data:text/javascript,' +
    encodeURIComponent(`
      import { registerHooks } from 'node:module';
      registerHooks({ resolve(specifier, context, next) {
        const result = next(specifier, context);
        const blocked = [
          '/research-project/project.mts', '/admission/owner.mts',
          '/composition/runtime.mts', '/runtime/driver.mts',
          '/session/owner.mts', '/child/execution.mts', '/tools/host.mts'
        ];
        if (blocked.some(path => result.url.endsWith(path)))
          throw new Error('Project execution unavailable: ' + result.url);
        return result;
      }});
    `);
  function readOnlyCli(...args) {
    return spawnSync(process.execPath, ['--import', guard, ...args], { encoding: 'utf8' });
  }
  const probe = readOnlyCli(
    '--input-type=module',
    '--eval',
    "await import('./src/research-project/project.mts')"
  );
  assert.equal(probe.status, 1);
  assert.match(probe.stderr, /Project execution unavailable/);
  const risk = (id = projectId) =>
    readOnlyCli('src/finance/planning/goal-risk-cli.mts', file, directory, id);
  const issue = () => {
    const r = readOnlyCli(
      'src/portfolio-ledger/private-cli.mts',
      'grant-read',
      store,
      directory,
      projectId,
      paths
    );
    assert.equal(r.status, 0, r.stderr);
  };
  issue();
  assert.equal(risk().status, 1);
  const review = await ledger.review(owner, { ...keys, acknowledge: d.anomalies.map((a) => a.id) });
  await ledger.confirm(owner, { ...keys, reviewSha256: review.reviewSha256 });
  issue();
  const result = risk();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).targets[0].scenarios[0].postGapCents, 28000);
  assert.equal(risk('wrong-project').status, 1);
  await rm(grant);
  assert.equal(risk().status, 1);
});
test('offline receipts recheck insurance and call calculations in a fresh process', async (t) => {
  const root = await temporary(t);
  const file = join(root, 'input.json');
  for (const kind of ['surrender', 'protection', 'calls']) {
    await write(file, sample[kind]());
    const report = cli('compare', kind, file);
    assert.equal(report.status, 0, report.stderr);
    const receipt = JSON.parse(report.stdout);
    await write(file, receipt);
    assert.equal(cli('compare', 'verify', file).status, 0);
    receipt.result = {};
    await write(file, receipt);
    assert.equal(cli('compare', 'verify', file).status, 1);
  }
});
