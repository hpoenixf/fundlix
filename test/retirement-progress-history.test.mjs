import assert from 'node:assert/strict';
import test from 'node:test';
import { retirementProgressExample as example } from '../src/gui/retirement-progress-example.mts';
import { reviewRetirementProgress as pure } from '../src/finance/planning/retirement-progress-review.mts';
import {
  retirementProgressReview as preview,
  prepareRetirementProgressConfirmation as confirm,
  readRetirementProgressHistory as read,
  listRetirementProgressHistory as list
} from '../src/household/retirement-progress-history.mts';

const scope = 'a'.repeat(64);
const other = 'b'.repeat(64);
const allow = () => true;
const save = (input, records = []) =>
  confirm(input, scope, preview(input, scope).previewSha256, records, allow);

test('confirmation preserves the exact pure result without storing raw input', () => {
  const input = example();
  const p = preview(input, scope);
  assert.equal(p.persisted, false);
  assert.deepEqual(p.progress, pure(input));
  assert.deepEqual(list([], scope, allow), []);
  const first = save(input);
  assert.equal(first.duplicate, false);
  assert.equal('input' in first.record, false);
  assert.deepEqual(first.record.progress, pure(input));
  const retry = save(input, [first.record]);
  assert.equal(retry.duplicate, true);
  assert.deepEqual(retry.record, first.record);
});

test('changed input rejects both stale confirmation and duplicate lookup', () => {
  const input = example();
  const first = save(input);
  const key = first.record.previewSha256;
  input.cashBudget = null;
  assert.throws(() => confirm(input, scope, key, [], allow), { code: 'HOUSEHOLD_CONFLICT' });
  assert.throws(() => confirm(input, scope, key, [first.record], allow), {
    code: 'HOUSEHOLD_CONFLICT'
  });
});

test('later evidence creates a new result without changing old UNKNOWN', () => {
  const input = example();
  input.attribution.coverage.valuation = null;
  input.cashBudget = null;
  const old = save(input).record;
  const now = save(example(), [old]).record;
  const records = [old, now];
  assert.notEqual(old.version, now.version);
  assert.equal(
    read(records, scope, old.version, allow).progress.attribution.components.valuation,
    null
  );
  assert.equal(
    read(records, scope, old.version, allow).progress.cashFloor.retirementNeed.status,
    'unknown'
  );
  assert.equal(
    read(records, scope, now.version, allow).progress.attribution.components.valuation,
    '0'
  );
  assert.deepEqual(
    list(records, scope, allow).map((r) => r.version),
    [old.version, now.version]
  );
});

test('wrong scope, corrupt result and duplicate stored entries are rejected', () => {
  const record = save(example()).record;
  const corrupt = structuredClone(record);
  corrupt.progress.attribution.differenceCents = '0';
  assert.throws(() => read([corrupt], scope, record.version, allow), { code: 'HOUSEHOLD_INVALID' });
  assert.throws(() => read([record], other, record.version, allow), { code: 'HOUSEHOLD_INVALID' });
  assert.throws(() => read([record, record], scope, record.version, allow), {
    code: 'HOUSEHOLD_INVALID'
  });
});

test('revoked version is neither listed nor readable nor resavable', () => {
  const input = example();
  const record = save(input).record;
  const denied = (v) => v !== record.version;
  assert.deepEqual(list([record], scope, denied), []);
  assert.throws(() => read([record], scope, record.version, denied), { code: 'HOUSEHOLD_REVOKED' });
  assert.throws(() => confirm(input, scope, record.previewSha256, [record], denied), {
    code: 'HOUSEHOLD_REVOKED'
  });
  assert.throws(() => confirm(input, scope, record.previewSha256, [], denied), {
    code: 'HOUSEHOLD_REVOKED'
  });
});

test('JSONB-style round trip retains the original digest and result', () => {
  const input = example();
  const record = save(input).record;
  const reordered = Object.fromEntries(Object.entries(input).reverse());
  assert.deepEqual(preview(reordered, scope), preview(input, scope));
  assert.notEqual(preview(input, scope).previewSha256, preview(input, other).previewSha256);
  assert.deepEqual(
    read([JSON.parse(JSON.stringify(record))], scope, record.version, allow),
    record
  );
});

test('preview rejects oversized input and confirmed result is independent of old facts events', () => {
  assert.throws(() => preview({ bad: 'x'.repeat(16001) }, scope), { code: 'HOUSEHOLD_INVALID' });
  const facts = { kind: 'confirm', draft: 'synthetic-draft', version: 'old-head' };
  const journal = [facts];
  const result = save(
    example(),
    journal.filter((r) => r.kind === 'retirement-progress-confirmed')
  );
  journal.push(result.record);
  assert.equal(
    journal.findLast((r) => r.kind === 'confirm'),
    facts
  );
  assert.equal(journal.length, 2);
});

test('confirmation cannot reuse a reviewed digest from another scope', () => {
  const input = example(),
    record = save(input).record;
  assert.throws(() => confirm(input, other, record.previewSha256, [record], allow), {
    code: 'HOUSEHOLD_INVALID'
  });
  assert.throws(() => confirm(example(), scope, '0'.repeat(64), [], allow), {
    code: 'HOUSEHOLD_CONFLICT'
  });
});
