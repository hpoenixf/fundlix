# Fundlix 2.0 Synthetic Reference Cases v1

[简体中文](wealth-life-reference.zh-CN.md)

This document summarizes the synthetic reference cases for [#275](https://github.com/hpoenixf/fundlix/issues/275) and the offline deductible balance example for [#470](https://github.com/hpoenixf/fundlix/issues/470). All numbers are fictional and intended only for regression checks—not production advice, underwriting, coverage decisions, or future payment estimates.

## Synthetic Household Reference Suite

The shared reference dataset lives in [reference-cases.v1.json](../../fixtures/wealth-life/reference-cases.v1.json) and is verified by `node --test test/wealth-life-reference.test.mjs` alongside the dependency boundary guard (`node --test test/planning-boundary.test.mjs`).

## Offline Deductible Balance Example (Synthetic)

From a clean clone, run the offline fixture and its focused tests without models, credentials, or network calls:

```sh
node src/finance/planning/deductible-balance-cli.mts --input fixtures/wealth-life/deductible-balance.v1.json
node --test test/deductible-balance.test.mjs
```

The command prints `{"remainingCents":80000}` (a remaining balance of `80000` cents).

### Inputs, Floor, and Failure Behavior

- **Supplied inputs (`fixtures/wealth-life/deductible-balance.v1.json`):** both fields must be nonnegative safe integers in cents supplied by the caller:
  - `annualDeductibleCents` (`200000`): the reference annual deductible amount.
  - `creditedCents` (`120000`): the deductible credit explicitly supplied for this calculation.
- **Zero floor:** the calculation computes `Math.max(0, annualDeductibleCents - creditedCents)`. When `creditedCents` meets or exceeds `annualDeductibleCents` (for example `{"annualDeductibleCents":200000,"creditedCents":250000}` via `--input -`), stdout is `{"remainingCents":0}`—never negative.
- **Invalid input:** missing `--input`, invalid JSON, or any value that is missing, negative, fractional, non-numeric, or outside JavaScript's safe integer range exits with status `1`, produces empty stdout, and writes an error to stderr (for example `{"annualDeductibleCents":-1,"creditedCents":120000}` prints `annualDeductibleCents must be a nonnegative safe integer`).

### Scope Boundary

This output is pure arithmetic over two caller-supplied numbers. It does not determine benefit eligibility, policy coverage, insurer reimbursement, deductibles for any other benefit, or future payment obligations.
