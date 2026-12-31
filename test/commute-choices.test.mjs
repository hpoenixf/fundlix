import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compareCommutes } from '../src/life-planning/commute-choices.mts';

const cli = 'src/life-planning/commute-choices-cli.mts';
const fixture = 'fixtures/wealth-life/commute-choices.v1.json';
const input = () => ({
  month: '2026-01',
  onsiteDays: 12,
  options: [
    { id: 'A', roundTripMinutes: 70, dailyCostCents: 900, monthlyFixedCents: 0 },
    { id: 'B', roundTripMinutes: 45, dailyCostCents: 650, monthlyFixedCents: 3500 }
  ]
});
const command = (path) => spawnSync(process.execPath, [cli, '--input', path], { encoding: 'utf8' });
const run = (value) => {
  const dir = mkdtempSync(join(tmpdir(), 'commute-choices-'));
  try {
    const path = join(dir, 'input.json');
    writeFileSync(path, JSON.stringify(value));
    return command(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
test('fixture reports the time and cost trade-off separately', () => {
  const result = command(fixture);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    month: '2026-01',
    onsiteDays: 12,
    currency: 'CNY',
    options: [
      { id: 'A', monthlyMinutes: 840, monthlyCostCents: 10800 },
      { id: 'B', monthlyMinutes: 540, monthlyCostCents: 11300 }
    ],
    comparison: 'trade-off',
    dominantId: null,
    secondMinusFirst: { minutes: -300, costCents: 500 }
  });
});

test('dominance works in either direction including one equal dimension, and ties stay ties', () => {
  const data = input();
  data.options[1] = { id: 'B', roundTripMinutes: 70, dailyCostCents: 901, monthlyFixedCents: 0 };
  let actual = compareCommutes(data);
  assert.equal(actual.comparison, 'dominant');
  assert.equal(actual.dominantId, 'A');
  assert.deepEqual(actual.secondMinusFirst, { minutes: 0, costCents: 12 });
  data.options.reverse();
  actual = compareCommutes(data);
  assert.equal(actual.comparison, 'dominant');
  assert.equal(actual.dominantId, 'A');
  assert.deepEqual(actual.secondMinusFirst, { minutes: 0, costCents: -12 });
  data.options[0] = { ...data.options[1], id: 'B' };
  actual = compareCommutes(data);
  assert.equal(actual.comparison, 'tie');
  assert.equal(actual.dominantId, null);
  assert.deepEqual(actual.secondMinusFirst, { minutes: 0, costCents: 0 });
});

test('zero onsite days retains standing fees', () => {
  const data = input();
  data.onsiteDays = 0;
  const actual = compareCommutes(data);
  assert.deepEqual(actual.options, [
    { id: 'A', monthlyMinutes: 0, monthlyCostCents: 0 },
    { id: 'B', monthlyMinutes: 0, monthlyCostCents: 3500 }
  ]);
  assert.equal(actual.comparison, 'dominant');
  assert.equal(actual.dominantId, 'A');
});

test('rejects invalid input with nonzero exit and no success JSON', () => {
  const data = input();
  const [a, b] = data.options;
  const invalid = [
    { options: [a, a] },
    { options: [a, { ...b, dailyCostCents: 1.5 }] },
    { options: [a, { ...b, monthlyFixedCents: 0.5 }] },
    { options: [a, { ...b, roundTripMinutes: -1 }] },
    { options: [a, { ...b, monthlyFixedCents: undefined }] },
    { options: [a, { ...b, dailyCostCents: undefined }] },
    { options: [a] },
    { month: undefined }
  ];
  for (const fields of invalid) {
    const result = run({ ...data, ...fields });
    assert.equal(result.status, 1, JSON.stringify(fields));
    assert.equal(result.stdout, '');
  }
});

test('rejects unsafe totals and invalid calendar input', () => {
  const data = input();
  for (const fields of [
    { onsiteDays: 1.5 },
    { month: '2026-13' },
    { month: '2026-02', onsiteDays: 29 }
  ]) {
    assert.throws(() => compareCommutes({ ...data, ...fields }));
  }
  data.options[0].dailyCostCents = Number.MAX_SAFE_INTEGER;
  assert.throws(() => compareCommutes(data));
});

test('equal cost favors the shorter commute regardless of position', () => {
  const data = input();
  data.options[1].monthlyFixedCents = 3000;
  assert.equal(compareCommutes(data).dominantId, 'B');
  data.options.reverse();
  assert.equal(compareCommutes(data).dominantId, 'B');
});

test('leap February permits 29 onsite days', () => {
  const data = input();
  data.month = '2028-02';
  data.onsiteDays = 29;
  assert.equal(compareCommutes(data).onsiteDays, 29);
});

test('raw fractions that round to integer commute costs and days fail regardless of option order', () => {
  const dir = mkdtempSync(join(tmpdir(), 'commute-integer-tokens-'));
  try {
    const path = join(dir, 'input.json');
    const runRaw = (value) => {
      writeFileSync(path, value);
      return command(path);
    };
    for (const [field, token] of [
      ['dailyCostCents', '900.00000000000001'],
      ['onsiteDays', '12.0000000000000001'],
      ['roundTripMinutes', '70.000000000000001'],
      ['monthlyFixedCents', '-1e-400'],
      ['dailyCostCents', '"900"']
    ]) {
      for (const reverse of [false, true]) {
        const data = input();
        if (reverse) data.options.reverse();
        const row = field === 'onsiteDays' ? data : data.options.find((o) => o.id === 'A');
        row[field] = 'TOKEN';
        const result = runRaw(JSON.stringify(data).replace('"TOKEN"', token));
        assert.equal(result.status, 1, field + '=' + token + ', reverse=' + reverse);
        assert.equal(result.stdout, '');
        assert.match(result.stderr, /Usage: commute-choices-cli/);
      }
    }
    const result = runRaw(
      JSON.stringify(input())
        .replace('"onsiteDays":12', '"onsiteDays":1.2e1')
        .replace('"dailyCostCents":900', '"dailyCostCents":900.00')
    );
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), compareCommutes(input()));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
