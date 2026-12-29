import { isDeepStrictEqual } from 'node:util';
import type { ToolExtension } from '../tools/host-contract.mts';

export const RETURN_LESSON_REVISION = 'return-lesson@1';
export const RETURN_LESSON_TOOL = 'learn_return_math';

// Menu relevance only, never a data grant or mandatory choice of method. The
// model can explain, ask for inputs or call this local calculator. Recent lesson
// context keeps ordinary follow-up questions eligible.
export function returnLessonRequested(question: string) {
  return /算术平均|几何平均|复利|复合(?:年|月|期)?(?:回报|收益|增长)|平均.{0,8}(?:收益|回报|赚)|波动率|标准差|凯利|再平衡|年收益|涨跌顺序|\b(?:arithmetic mean|geometric mean|average (?:annual )?(?:return|gain)|compound(?:ing|ed)? (?:return|growth)|compound interest|cagr|volatility|standard deviation|kelly|rebalance|rebalancing)\b/iu.test(
    question.normalize('NFKC')
  );
}

const maxPeriods = 24;
const maxCapital = 1e12;
const maxReturn = 10000;
const fail = () => {
  throw Object.assign(new Error('RETURN_LESSON_INVALID_INPUT'), {
    code: 'RETURN_LESSON_INVALID_INPUT'
  });
};
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function exact(value: Record<string, unknown>, keys: readonly string[]) {
  if (Object.keys(value).sort().join(',') !== [...keys].sort().join(',')) fail();
}
function numberIn(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    return fail();
  return Object.is(value, -0) ? 0 : value;
}
function capital(value: unknown): number {
  return numberIn(value, 0.01, maxCapital);
}
function rates(value: unknown): number[] {
  if (!Array.isArray(value) || !value.length || value.length > maxPeriods) return fail();
  const result = Array.from(value, (v) => numberIn(v, -100, maxReturn));
  // Without new capital a later percentage return on a zero balance is undefined.
  if (result.slice(0, -1).includes(-100)) return fail();
  return result;
}
function period(value: unknown) {
  if (value !== 'year' && value !== 'quarter' && value !== 'month' && value !== 'equal-period')
    return fail();
  return value;
}
function path(initialCapital: number, returnsPercent: readonly number[]) {
  let balance = initialCapital;
  let growthFactor = 1;
  const steps = returnsPercent.map((returnPercent, index) => {
    const opening = balance;
    const factor = 1 + returnPercent / 100;
    growthFactor *= factor;
    balance *= factor;
    if (factor > 0 && (growthFactor === 0 || balance === 0)) return fail();
    return { period: index + 1, opening, returnPercent, closing: balance };
  });
  return { steps, terminalCapital: balance, growthFactor };
}
function sequence(initialCapital: number, returnsPercent: number[]) {
  const track = path(initialCapital, returnsPercent);
  const periods = returnsPercent.length;
  const arithmeticMeanPercent = returnsPercent.reduce((sum, r) => sum + r, 0) / periods;
  const deviationsPercentPoints = returnsPercent.map((r) => r - arithmeticMeanPercent);
  const squaredSum = deviationsPercentPoints.reduce((sum, deviation) => sum + deviation ** 2, 0);
  const geometricMeanGrowthFactor = track.growthFactor ** (1 / periods);
  return {
    ...track,
    periods,
    cumulativeReturnPercent: (track.growthFactor - 1) * 100,
    arithmeticMeanPercent,
    geometricMeanGrowthFactor,
    geometricMeanReturnPercent: (geometricMeanGrowthFactor - 1) * 100,
    deviationsPercentPoints,
    populationStdDevPercent: Math.sqrt(squaredSum / periods),
    sampleStdDevPercent: periods > 1 ? Math.sqrt(squaredSum / (periods - 1)) : null
  };
}

function allocationList(value: unknown): number[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 8) return fail();
  return Array.from(value, (v) => numberIn(v, 0, 100));
}
function count(value: unknown) {
  const n = numberIn(value, 0, maxPeriods);
  if (!Number.isInteger(n)) return fail();
  return n;
}

// The input is supplied or synthetic, not market evidence. Percent arguments are
// human percentages (50 = +50%), not decimal returns. No money is moved.
export function calculateReturnLesson(input: unknown) {
  if (!record(input)) return fail();
  const base = {
    schemaVersion: RETURN_LESSON_REVISION,
    provenance: 'explicit-input-unverified',
    returnUnit: 'percent',
    capitalUnit: 'same-as-initial-capital',
    noExternalCashFlows: true,
    feesAndTaxes: 'no-additional-fees-or-taxes',
    arithmetic: 'IEEE-754 binary64; no rounding applied'
  };
  const initialCapital = capital(input.initialCapital);
  if (input.mode === 'sequence') {
    exact(input, ['mode', 'initialCapital', 'period', 'returnsPercent']);
    const frequency = period(input.period);
    const returnsPercent = rates(input.returnsPercent);
    return {
      ...base,
      mode: input.mode,
      initialCapital,
      period: frequency,
      returnsPercent,
      ...sequence(initialCapital, returnsPercent),
      interpretation:
        'Equal periods, total returns; standard deviation is not loss probability or drawdown. Not a forecast.'
    };
  }
  if (input.mode === 'equal-weight') {
    exact(input, ['mode', 'initialCapital', 'period', 'leftReturnsPercent', 'rightReturnsPercent']);
    const frequency = period(input.period);
    const leftReturnsPercent = rates(input.leftReturnsPercent);
    const rightReturnsPercent = rates(input.rightReturnsPercent);
    if (leftReturnsPercent.length !== rightReturnsPercent.length) return fail();
    const left = path(initialCapital / 2, leftReturnsPercent);
    const right = path(initialCapital / 2, rightReturnsPercent);
    const noRebalanceTerminalCapital = left.terminalCapital + right.terminalCapital;
    const rebalancedReturns = leftReturnsPercent.map((r, i) => (r + rightReturnsPercent[i]) / 2);
    const rebalanced = path(initialCapital, rebalancedReturns);
    return {
      ...base,
      mode: input.mode,
      initialCapital,
      period: frequency,
      leftReturnsPercent,
      rightReturnsPercent,
      noRebalanceTerminalCapital,
      left,
      right,
      rebalanced,
      interpretation:
        'Two initially equal allocations, restored to equal weights between periods; no fees/taxes. Rebalancing need not improve returns.'
    };
  }
  if (input.mode === 'kelly-even-money') {
    exact(input, [
      'mode',
      'initialCapital',
      'winProbabilityPercent',
      'wins',
      'losses',
      'allocationPercents'
    ]);
    const winProbabilityPercent = numberIn(input.winProbabilityPercent, 0, 100);
    const wins = count(input.wins);
    const losses = count(input.losses);
    if (
      wins + losses < 1 ||
      wins + losses > maxPeriods ||
      (winProbabilityPercent === 0 && wins > 0) ||
      (winProbabilityPercent === 100 && losses > 0)
    )
      return fail();
    const allocationPercents = allocationList(input.allocationPercents);
    const p = winProbabilityPercent / 100;
    const optimalFraction = Math.max(0, 2 * p - 1);
    // No leverage or short position. Zero capital on a specified losing round
    // remains zero; the expected log is -Infinity when ruin has positive probability.
    const examples = allocationPercents.map((allocationPercent) => {
      const f = allocationPercent / 100;
      const expectedLogGrowth =
        f === 1 && p < 1 ? null : p * Math.log1p(f) + (p === 1 ? 0 : (1 - p) * Math.log1p(-f));
      return {
        allocationPercent,
        winMultiplier: 1 + f,
        lossMultiplier: 1 - f,
        pathTerminalCapital: initialCapital * (1 + f) ** wins * (1 - f) ** losses,
        expectedLogGrowth,
        expectedLogIsNegativeInfinity: expectedLogGrowth === null
      };
    });
    return {
      ...base,
      mode: input.mode,
      initialCapital,
      winProbabilityPercent,
      wins,
      losses,
      optimalFractionPercent: optimalFraction * 100,
      examples,
      interpretation:
        'Hypothetical independent repeated even-money outcomes with known probability, full loss of the allocated fraction on failure. Maximizes expected log growth, not expected terminal capital. The specified win/loss counts are not a forecast or a real-asset allocation recommendation.'
    };
  }
  return fail();
}

const capitalSchema = { type: 'number', minimum: 0.01, maximum: maxCapital };
const periodSchema = { type: 'string', enum: ['year', 'quarter', 'month', 'equal-period'] };
const returnsSchema = {
  type: 'array',
  minItems: 1,
  maxItems: maxPeriods,
  items: { type: 'number', minimum: -100, maximum: maxReturn }
};
const percentageSchema = { type: 'number', minimum: 0, maximum: 100 };
const countSchema = { type: 'integer', minimum: 0, maximum: maxPeriods };
function shape(mode: string, fields: Record<string, object>) {
  const properties = {
    mode: { type: 'string', const: mode },
    initialCapital: capitalSchema,
    ...fields
  };
  return {
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false
  };
}

export function returnLessonTool(): ToolExtension {
  const compute = (args: unknown) => calculateReturnLesson(args);
  return {
    name: RETURN_LESSON_TOOL,
    recoveryVersion: RETURN_LESSON_REVISION,
    description:
      'Local educational return math; use synthetic tutorial inputs or explicit user-provided equal-period total returns, without deposits/withdrawals. Express percentages as 50 for +50%, not 0.5. sequence shows step-by-step amounts, arithmetic mean, geometric growth and both volatility denominators; explain substituted values, then let user change one condition in a synthetic example or with confirmed inputs. equal-weight compares holding two paths with restoring equal weights each period. kelly-even-money requires a known hypothetical win probability and equal allocated win/loss; never infer probability/payoff from stock volatility or history, or give real portfolio sizing. Missing distribution: explain what is needed, do not call with guessed inputs. No network or verified market evidence.',
    parameters: {
      type: 'object',
      oneOf: [
        shape('sequence', { period: periodSchema, returnsPercent: returnsSchema }),
        shape('equal-weight', {
          period: periodSchema,
          leftReturnsPercent: returnsSchema,
          rightReturnsPercent: returnsSchema
        }),
        shape('kelly-even-money', {
          winProbabilityPercent: percentageSchema,
          wins: countSchema,
          losses: countSchema,
          allocationPercents: { type: 'array', minItems: 1, maxItems: 8, items: percentageSchema }
        })
      ]
    },
    validate: compute,
    execute: compute,
    reconcile: compute,
    verifyResult(value, { call }) {
      if (!isDeepStrictEqual(value, compute(call.arguments))) fail();
    }
  };
}
