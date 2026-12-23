import assert from 'node:assert/strict';
import test from 'node:test';
import { reportReceipt, validateReceipt } from './report-example.mjs';

test('the two report operands cite their own public PDFs', () => {
  const r = reportReceipt();
  assert.deepEqual(r.rows.map(x => x.normalizedValue), [1000, 1200]);
  assert.equal(r.ratioIncrease, 0.2);
});
test('a wrong PDF, another calculation receipt or a mismatched source page fails', () => {
  for (const mutate of [
    r => { r.rows[0].originalSha256 = r.rows[1].originalSha256; },
    r => r.operandReceiptIds.reverse(),
    r => { r.rows[0].sourceRef = r.rows[1].sourceRef; },
  ]) {
    const r = structuredClone(reportReceipt());
    mutate(r);
    assert.throws(() => validateReceipt(r));
  }
});

test('the same document and page cannot refer to a different material revision', () => {
  const r = structuredClone(reportReceipt());
  // This is the manifest of the synthetic FY2024 PDF with one extra newline.
  // Its page number and document ID are unchanged, but its byte version differs.
  r.rows[0].sourceRef =
    'orion-fy2024@047d36ed0486757f30c1e7c342c4b5d5f1ecec2ffae29940c1746ad8e8a548d4:p1';
  assert.throws(() => validateReceipt(r), /locked material version and page/);
});

test('each reported amount reproduces its comparable value in the units of that filing', () => {
  const { rows } = reportReceipt();
  assert.deepEqual(rows.map(({ period, raw, reportedUnit, scale, normalizedValue }) =>
    [period, raw, reportedUnit, scale, normalizedValue]), [
    ['FY2024', '1,000', 'USD million', 1, 1000],
    ['FY2025', '1.2', 'USD billion', 1000, 1200]
  ]);
  for (const change of [{ raw: '1.3' }, { raw: 'N/A' }, { reportedUnit: 'CNY' },
    { reportedUnit: 'USD million' }, { scale: 1 }]) {
    const r = structuredClone(reportReceipt());
    Object.assign(r.rows[1], change);
    assert.throws(() => validateReceipt(r));
  }
});
