import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import {
  digest,
  inspectPortfolioInput,
  portfolioOverview
} from '../src/portfolio-ledger/model.mts';
import { overview } from '../src/household/review.mts';
import { facts } from '../src/household/facts.mts';
import {
  fundsBoard,
  assignFund,
  fundAssignmentRequest
} from '../src/household/funds-allocation.mts';
import {
  policyInput,
  changePolicy,
  policyView,
  policyMatrix
} from '../src/household/coverage-record.mts';
import { sample } from '../fixtures/household/demo.mjs';

test('assign purposes to existing balances once; no automatic advice and member is separate metadata', async () => {
  const input = facts.parse(sample()),
    portfolioInput = inspectPortfolioInput(
      JSON.parse(await readFile('fixtures/portfolio-ledger/january.json'))
    ).input;
  const snapshot = { versionId: 'portfolio:' + digest(portfolioInput), input: portfolioInput };
  const build = (rows) => fundsBoard(input, 'head', snapshot, rows, () => true);
  const empty = build([]);
  assert.ok(empty.assets.length > 1);
  assert.ok(empty.assets.every((a) => a.group === '未分类' && a.member === '未标记'));
  const whole = empty.assets.reduce((n, r) => n + (r.cents ?? 0), 0);
  assert.equal(empty.groupTotals[3].knownCents, whole);
  const rows = [];
  for (const [i, asset] of empty.assets.entries()) {
    const board = build(rows);
    rows.push(
      assignFund(
        fundAssignmentRequest.parse({
          action: 'assign-fund',
          snapshot: board.snapshot,
          key: asset.key,
          previous: null,
          group: i % 2 ? '活钱' : '长期',
          member: i % 2 ? '本人' : '家人 B'
        }),
        board
      )
    );
  }
  const assigned = build(rows);
  assert.equal(
    assigned.assets.reduce((n, r) => n + (r.cents ?? 0), 0),
    whole
  );
  assert.equal(
    assigned.groupTotals.reduce((n, r) => n + (r.knownCents ?? 0), 0),
    whole
  );
  assert.equal(assigned.groupTotals[3].count, 0);
  assert.equal(
    assigned.byMember.find((r) => r.member === '家人 B').totals[2].knownCents,
    assigned.groupTotals[2].knownCents
  );
  const row = assigned.assets[0];
  const request = {
    action: 'assign-fund',
    snapshot: assigned.snapshot,
    key: row.key,
    previous: row.revision,
    group: '稳健',
    member: '本人'
  };
  const revised = assignFund(fundAssignmentRequest.parse(request), assigned),
    newBoard = build([...rows, revised]);
  assert.equal(newBoard.assets.length, assigned.assets.length);
  assert.equal(newBoard.groupTotals[1].count, 1);
  assert.throws(() => assignFund(request, newBoard), { code: 'HOUSEHOLD_CONFLICT' });
  assert.equal(fundAssignmentRequest.safeParse({ ...request, amountCents: 123 }).success, false);
  assert.equal(fundAssignmentRequest.safeParse({ ...request, member: 'name' }).success, false);
  const revoked = fundsBoard(
    input,
    'head',
    snapshot,
    [...rows, revised],
    (rev) => rev !== revised.revision
  );
  assert.equal(revoked.assets[0].group, '未分类');
  input.balances[0].id = portfolioInput.accounts[0].accountId;
  const overlap = build(rows);
  assert.equal(overlap.overlap.length, 1);
  assert.ok(!overlap.assets.some((a) => a.label.includes(portfolioInput.accounts[0].accountId)));
  assert.equal(overlap.partial, true);
  assert.throws(() => assignFund(request, overlap), { code: 'HOUSEHOLD_CONFLICT' });
  assert.ok(
    fundsBoard(null, null, null, [], () => true).groupTotals.every(
      (t) => t.knownCents === null && t.count === 0
    )
  );
});

test('a partial source account remains partial on the funds board without changing known amounts', async () => {
  const input = facts.parse(sample());
  const raw = JSON.parse(await readFile('fixtures/portfolio-ledger/january.json'));
  raw.asOf = input.asOf;
  for (const account of raw.accounts)
    for (const position of account.positions) position.navDate = input.asOf;
  const published = () => {
    const { input: holding, anomalies } = inspectPortfolioInput(raw);
    const snapshot = { versionId: 'portfolio:' + digest(holding), input: holding };
    return { snapshot, anomalies, board: fundsBoard(input, 'head', snapshot, [], () => true) };
  };
  const full = published();
  assert.equal(full.board.partial, false);
  assert.equal(portfolioOverview(full.snapshot.input, full.snapshot.versionId).complete, true);
  raw.accounts[0].complete = false;
  const incomplete = published();
  assert.ok(incomplete.anomalies.some((a) => a.code === 'PARTIAL_ACCOUNT'));
  assert.equal(
    portfolioOverview(incomplete.snapshot.input, incomplete.snapshot.versionId).complete,
    false
  );
  assert.equal(overview(input, [incomplete.snapshot]).coverage, 'partial');
  assert.equal(incomplete.board.partial, true);
  assert.deepEqual(incomplete.board.groupTotals, full.board.groupTotals);
});

test('matrix counts recorded policies and scheduled annual premiums; not actual payments or coverage adequacy', () => {
  const base = {
    type: '医疗险',
    insured: '本人',
    currency: 'CNY',
    premiumCents: 10000,
    frequency: 'quarterly',
    payFrom: '2026-10-01',
    payThrough: '2027-07-01',
    coverFrom: '2026-09-01',
    coverThrough: null,
    renewalReview: null
  };
  const policy = (id, patch = {}) =>
    changePolicy(
      {
        action: 'policy-save',
        id,
        previous: null,
        input: policyInput.parse({ ...base, ...patch })
      },
      undefined,
      () => true
    );
  const p = policy('a'),
    r = policy('b', {
      insured: '家人 B',
      type: '寿险',
      frequency: 'once',
      payThrough: base.payFrom,
      premiumCents: 50000
    });
  const archived = { ...policy('c'), archived: true };
  const date = '2026-12-25',
    records = [p, r, archived].map((p) => policyView(p, date));
  assert.equal(records[0].yearPremiumCents, 10000);
  assert.equal(records[0].paymentPeriods, 4);
  assert.equal(records[1].scheduledEndPassed, true);
  const matrix = policyMatrix(records, date);
  assert.equal(matrix.rows.length, 2);
  assert.equal(matrix.totalYearPremiumCents, 60000);
  assert.equal(matrix.rows.find((r) => r.member === '本人').count, 1);
  assert.equal(
    matrix.rows.find((r) => r.member === '家人 B').categories.find((c) => c.type === '寿险').count,
    1
  );
  assert.match(matrix.sharePreview, /医疗险 1 份/);
  assert.doesNotMatch(matrix.sharePreview, /家人 B|本人|60000|2026/);
});

test('fund classification follows position identity, not valuation or account changes', async () => {
  const input = facts.parse(sample());
  const raw = JSON.parse(await readFile('fixtures/portfolio-ledger/january.json'));
  const snapshot = (source) => {
    const { input } = inspectPortfolioInput(source);
    return { versionId: 'portfolio:' + digest(input), input };
  };
  const build = (source, assignments = []) =>
    fundsBoard(input, 'head', snapshot(source), assignments, () => true);
  const position = (board, account, fund) =>
    board.assets.find((asset) => asset.label === `${account} / ${fund}`);

  const first = build(raw);
  const asset = position(first, 'synthetic-a', '000001');
  assert.ok(asset);
  const request = fundAssignmentRequest.parse({
    action: 'assign-fund',
    snapshot: first.snapshot,
    key: asset.key,
    previous: null,
    group: '长期',
    member: '本人'
  });
  const assignment = assignFund(request, first);
  const history = [assignment];

  const next = structuredClone(raw);
  next.asOf = '2030-02-28';
  for (const account of next.accounts)
    for (const holding of account.positions) holding.navDate = next.asOf;
  next.accounts[0].positions[0].nav = '1.1';
  next.accounts[0].positions[0].valueCents = 110000;
  next.accounts[0].declaredTotalCents = 150000;

  const updated = build(next, history);
  const same = position(updated, 'synthetic-a', '000001');
  assert.notEqual(updated.snapshot, first.snapshot);
  assert.equal(same.key, asset.key);
  assert.equal(same.cents, 110000);
  assert.equal(same.group, '长期');
  assert.equal(same.revision, assignment.revision);
  assert.equal(position(updated, 'synthetic-b', '000001').group, '未分类');
  // Use the current assignment revision but the stale valuation snapshot.
  assert.throws(() => assignFund({ ...request, previous: assignment.revision }, updated), {
    code: 'HOUSEHOLD_CONFLICT'
  });

  const replacement = structuredClone(next);
  replacement.accounts[0].positions[0].fundCode = '000004';
  const changed = build(replacement, history);
  const newAsset = position(changed, 'synthetic-a', '000004');
  assert.notEqual(newAsset.key, asset.key);
  assert.equal(newAsset.group, '未分类');
  assert.equal(newAsset.revision, null);
  assert.equal(position(changed, 'synthetic-a', '000001'), undefined);

  const original = position(build(raw, history), 'synthetic-a', '000001');
  assert.equal(original.cents, 100000);
  assert.equal(original.group, '长期');
  assert.equal(original.revision, assignment.revision);
});
