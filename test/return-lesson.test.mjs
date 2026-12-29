import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateReturnLesson,
  returnLessonRequested,
  returnLessonTool
} from '../src/finance/return-lesson.mts';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, `${a} != ${b}`);
const series = (returnsPercent, period = 'year', initialCapital = 100) =>
  calculateReturnLesson({ mode: 'sequence', initialCapital, period, returnsPercent });
const pair = (leftReturnsPercent, rightReturnsPercent) =>
  calculateReturnLesson({
    mode: 'equal-weight',
    initialCapital: 100,
    period: 'year',
    leftReturnsPercent,
    rightReturnsPercent
  });
const kelly = (winProbabilityPercent, allocations = [20, 50, 100]) =>
  calculateReturnLesson({
    mode: 'kelly-even-money',
    initialCapital: 100,
    winProbabilityPercent,
    wins: 6,
    losses: 4,
    allocationPercents: allocations
  });

test('same arithmetic average, different compounded capital and measured volatility', () => {
  const a = series([5, 5]);
  const b = series([50, -40]);
  close(a.arithmeticMeanPercent, 5);
  close(b.arithmeticMeanPercent, 5);
  close(a.terminalCapital, 110.25);
  close(a.cumulativeReturnPercent, 10.25);
  close(a.geometricMeanReturnPercent, 5);
  assert.equal(a.populationStdDevPercent, 0);
  close(b.steps[0].closing, 150);
  close(b.steps[1].opening, 150);
  close(b.terminalCapital, 90);
  close(b.cumulativeReturnPercent, -10);
  close(b.geometricMeanReturnPercent, -5.131670194948623);
  close(b.geometricMeanGrowthFactor, Math.sqrt(0.9));
  close(100 * b.geometricMeanGrowthFactor ** 2, 90);
  assert.deepEqual(b.deviationsPercentPoints, [45, -45]);
  close(b.populationStdDevPercent, 45);
  close(b.sampleStdDevPercent, 45 * Math.sqrt(2));
  assert.equal(b.period, 'year');
  assert.equal(b.noExternalCashFlows, true);
  assert.equal(b.provenance, 'explicit-input-unverified');
});

test('reversing returns changes the intermediate balance, not the compound result', () => {
  const reverse = series([-40, 50]);
  close(reverse.steps[0].closing, 60);
  close(reverse.terminalCapital, series([50, -40]).terminalCapital);
  close(reverse.geometricMeanReturnPercent, series([50, -40]).geometricMeanReturnPercent);
});

test('equal-weight rebalancing is path-dependent, not free guaranteed growth', () => {
  const opposing = pair([50, -40], [-40, 50]);
  close(opposing.noRebalanceTerminalCapital, 90);
  close(opposing.rebalanced.terminalCapital, 110.25);
  const synchronized = pair([50, -40], [50, -40]);
  close(synchronized.noRebalanceTerminalCapital, 90);
  close(synchronized.rebalanced.terminalCapital, 90);
  const persistent = pair([50, 50], [-40, -40]);
  assert.ok(persistent.noRebalanceTerminalCapital > persistent.rebalanced.terminalCapital);
});

test('Kelly is the known-probability even-money model, not an inference from volatility', () => {
  const a = kelly(60);
  close(a.optimalFractionPercent, 20);
  close(kelly(55).optimalFractionPercent, 10);
  const [moderate, aggressive, ruin] = a.examples;
  close(moderate.pathTerminalCapital, 122.30590464);
  close(aggressive.pathTerminalCapital, 71.19140625);
  assert.equal(ruin.pathTerminalCapital, 0);
  assert.equal(ruin.expectedLogGrowth, null);
  assert.equal(ruin.expectedLogIsNegativeInfinity, true);
  assert.ok(moderate.expectedLogGrowth > aggressive.expectedLogGrowth);
  assert.equal(kelly(40).optimalFractionPercent, 0);
});

test('last-period total loss, one observation and monthly frequency are explicit', () => {
  const wiped = series([10, -100]);
  assert.equal(wiped.terminalCapital, 0);
  assert.equal(wiped.geometricMeanReturnPercent, -100);
  const singleton = series([5], 'month');
  assert.equal(singleton.sampleStdDevPercent, null);
  assert.equal(singleton.populationStdDevPercent, 0);
  assert.equal(singleton.period, 'month');
  close(singleton.geometricMeanReturnPercent, 5);
});

test('invalid shape, invalid period, missing distribution and zero-base continuation are rejected', () => {
  const base = { mode: 'sequence', initialCapital: 100, period: 'year', returnsPercent: [50, -40] };
  for (const invalid of [
    { ...base, cashflow: 100 },
    { ...base, returnsPercent: [] },
    { ...base, returnsPercent: [Infinity] },
    { ...base, returnsPercent: [null] },
    { ...base, returnsPercent: ['50'] },
    { ...base, returnsPercent: [-101] },
    { ...base, returnsPercent: [-100, 50] },
    { ...base, returnsPercent: Array(25).fill(1) },
    { ...base, period: 'unknown' },
    { ...base, initialCapital: 0 },
    { mode: 'kelly-even-money', initialCapital: 100, volatility: 45 },
    {
      mode: 'equal-weight',
      initialCapital: 100,
      period: 'year',
      leftReturnsPercent: [50],
      rightReturnsPercent: [-40, 50]
    }
  ])
    assert.throws(() => calculateReturnLesson(invalid), /RETURN_LESSON_INVALID_INPUT/);
});

test('a local lesson result is re-derived from exact inputs on replay and cannot invent evidence', async () => {
  const tool = returnLessonTool();
  const args = { mode: 'sequence', initialCapital: 100, period: 'year', returnsPercent: [50, -40] };
  const context = { callId: 'lesson' };
  const value = await tool.execute(args, context);
  assert.deepEqual(await tool.reconcile(args, context), value);
  const call = { id: 'lesson', name: tool.name, arguments: args };
  assert.doesNotThrow(() => tool.verifyResult(value, { call }));
  assert.throws(
    () => tool.verifyResult({ ...value, terminalCapital: 110 }, { call }),
    /RETURN_LESSON_INVALID_INPUT/
  );
  assert.equal(Object.hasOwn(value, 'sourceRef'), false);
  assert.equal(Object.hasOwn(value, 'resultRef'), false);
});

test('ordinary natural phrasing selects a local option without imposing an investment decision', () => {
  assert.equal(returnLessonRequested('为什么平均年收益 5% 还亏钱？'), true);
  assert.equal(returnLessonRequested('只给波动率，凯利该投几成？'), true);
  assert.equal(returnLessonRequested('Show the geometric mean and reverse the order.'), true);
  assert.equal(returnLessonRequested('请问今天几点？'), false);
});
