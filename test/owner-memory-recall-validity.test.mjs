import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { classifyMemoryValidity } from '../src/owner-memory/recall-validity.mts';

const frozen = JSON.parse(
  await readFile(new URL('../fixtures/memory/recall-conflicts.v1.json', import.meta.url), 'utf8')
);
const from = '2027-05-01T00:00:00Z';
// For this independent test the fixture author explicitly declares the start;
// it is not extracted from the tuition wording or guessed from recordedAt.
const tuition = Object.freeze({
  kind: 'temporary',
  effectiveFrom: from,
  expiresAt: frozen.tuition.expiresAt
});

test('executes the frozen tuition oracle at before, expiry and after instants', () => {
  for (const { at, state } of frozen.expected.tuition)
    assert.equal(classifyMemoryValidity(tuition, at), state);
});

test('fact time covers future start and exact inclusive start, not migration time', () => {
  assert.equal(classifyMemoryValidity(tuition, '2027-04-30T23:59:59.999Z'), 'not-yet-effective');
  assert.equal(classifyMemoryValidity(tuition, from), 'active');
  const migrated = { validity: tuition, recordedAt: '2027-06-10T00:00:00Z' };
  assert.equal(classifyMemoryValidity(migrated.validity, migrated.recordedAt), 'expired');
  assert.equal(classifyMemoryValidity(migrated.validity, frozen.at[0]), 'active');
  assert.deepEqual(migrated.validity, tuition);
});

test('missing explicit timing remains unknown instead of inferring from text or a save date', () => {
  const legacy = Object.freeze({ body: frozen.undated.text, updated_at: frozen.at[0] });
  assert.equal(
    classifyMemoryValidity(legacy.validity, frozen.at[2]),
    frozen.expected.undated.state
  );
  assert.equal(classifyMemoryValidity(null, frozen.at[0]), 'unknown-date');
  assert.throws(() => classifyMemoryValidity(legacy, frozen.at[0]), /MEMORY_VALIDITY_INPUT/);
});

test('partial temporary timing cannot establish activity but a known boundary excludes', () => {
  const withoutStart = { ...tuition, effectiveFrom: null };
  const withoutExpiry = { ...tuition, expiresAt: null };
  assert.equal(classifyMemoryValidity(withoutStart, frozen.at[0]), 'unknown-date');
  assert.equal(classifyMemoryValidity(withoutStart, frozen.at[1]), 'expired');
  assert.equal(classifyMemoryValidity(withoutExpiry, frozen.at[2]), 'unknown-date');
  assert.equal(classifyMemoryValidity(withoutExpiry, '2027-04-01T00:00:00Z'), 'not-yet-effective');
  assert.equal(
    classifyMemoryValidity({ ...withoutExpiry, effectiveFrom: null }, frozen.at[2]),
    'unknown-date'
  );
});

test('explicit long-term preference with known onset is not subject to an arbitrary expiry', () => {
  const preference = { kind: 'long-term-preference', effectiveFrom: from };
  assert.equal(classifyMemoryValidity(preference, '2050-01-01T00:00:00Z'), 'active');
  assert.equal(classifyMemoryValidity(preference, '2027-04-01T00:00:00Z'), 'not-yet-effective');
  assert.equal(
    classifyMemoryValidity({ ...preference, effectiveFrom: null }, frozen.at[2]),
    'unknown-date'
  );
});

test('rejects normalized impossible dates, ambiguous local time and malformed bounds', () => {
  for (const invalid of [
    '2027-02-29T00:00:00Z',
    '2027-04-31T00:00:00.000Z',
    '2027-06-01T24:00:00Z',
    '2027-06-01',
    '2027-06-01T00:00:00',
    '2027-06-01T00:00:00+08:00',
    'not a timestamp'
  ]) {
    assert.throws(() => classifyMemoryValidity(tuition, invalid), /MEMORY_VALIDITY_INSTANT/);
    assert.throws(
      () => classifyMemoryValidity({ ...tuition, expiresAt: invalid }, frozen.at[0]),
      /MEMORY_VALIDITY_INSTANT/
    );
  }
  assert.equal(classifyMemoryValidity(tuition, '2027-06-01T00:00:00.000Z'), 'expired');
});

test('malformed validity metadata cannot become an active fact', () => {
  for (const value of [
    'temporary',
    [],
    { kind: 'temporary', effectiveFrom: from },
    { kind: 'long-term-preference', effectiveFrom: from, expiresAt: null },
    { ...tuition, recorded_at: frozen.at[0] },
    { kind: 'created', effectiveFrom: from }
  ])
    assert.throws(() => classifyMemoryValidity(value, frozen.at[0]), /MEMORY_VALIDITY_INPUT/);
  for (const end of [from, '2027-04-30T00:00:00Z'])
    assert.throws(
      () => classifyMemoryValidity({ ...tuition, expiresAt: end }, frozen.at[0]),
      /MEMORY_VALIDITY_INTERVAL/
    );
});
