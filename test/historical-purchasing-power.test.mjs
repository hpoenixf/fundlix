import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const fixture = 'fixtures/finance/historical-purchasing-power.json';
const example = JSON.parse(readFileSync(fixture, 'utf8'));

function run(data) {
  return spawnSync(
    process.execPath,
    ['src/finance/historical-purchasing-power-cli.mts', '--input', data ? '-' : fixture],
    { input: JSON.stringify(data), encoding: 'utf8' }
  );
}

test('CPI 100 to 105 puts a later amount of 105 alongside the earlier amount', () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { earlierAmount: 96, laterInEarlierUnits: 100 });
});

test('falling prices increase purchasing power even when neither index is 100', () => {
  const result = run({
    earlier: { ...example.earlier, index: 125.5 },
    later: { ...example.later, index: 62.75, amount: 50 }
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).laterInEarlierUnits, 100);
});

for (const [period, change, expected] of [
  ['earlier', { index: 0 }, /positive index/],
  ['later', { index: -1 }, /positive index/],
  ['earlier', { index: undefined }, /positive index/],
  ['later', { index: '105' }, /positive index/],
  ['later', { series: 'other' }, /same series and base/],
  ['earlier', { base: '2010=100' }, /same series and base/],
  ['later', { base: ' ' }, /Missing index base/],
  ['earlier', { amount: null }, /finite amount/],
  ['later', { index: Number.MIN_VALUE }, /numeric range/]
]) {
  test(`rejects ${period} ${Object.keys(change)[0]} = ${Object.values(change)[0]}`, () => {
    const result = run({ ...example, [period]: { ...example[period], ...change } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, expected);
    assert.equal(result.stdout, '');
  });
}
