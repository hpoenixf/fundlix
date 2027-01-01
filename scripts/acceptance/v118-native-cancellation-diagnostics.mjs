import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

// Only the two synthetic cancellation tests may emit this supplementary summary.
// Never copy TAP error text, stack, source values or unrecognized diagnostics.
const variants = new Map([
  [
    'native root cancellation fences a late Child result without another charge or publication',
    'late-child'
  ],
  [
    'native cancellation retains a debited PostgreSQL ordinal without an Admission ticket',
    'reserved-before-admission'
  ]
]);
const failures = new Set([
  'testCodeFailure',
  'testTimeoutFailure',
  'testAborted',
  'cancelledByParent',
  'testDidNotFinish'
]);
const phases = new Set([
  'started',
  'workspace-ready',
  'child-entered',
  'child-cancelled',
  'ordinal-reserved',
  'ledger-read',
  'root-cancelled',
  'worker-settled',
  'cold-read'
]);
const unknown = 'unknown';

export async function summarizeNativeCancellation(lines) {
  const results = new Map();
  let record,
    inDiagnostics = false,
    diagnosticsClosed = false;
  for await (const line of lines) {
    if (/^(?:# Subtest: |(?:not )?ok \d+ - |1\.\.)/.test(line)) {
      record = undefined;
      inDiagnostics = false;
      diagnosticsClosed = false;
      const name = /^not ok \d+ - (.+)$/.exec(line)?.[1];
      const variant = variants.get(name);
      if (variant && !results.has(variant)) {
        record = { failureType: unknown, duration: unknown, phase: unknown, elapsed: unknown };
        results.set(variant, record);
      }
      continue;
    }
    if (!record) continue;
    if (line === '  ---' && !diagnosticsClosed) {
      inDiagnostics = true;
      continue;
    }
    if (line === '  ...' && inDiagnostics) {
      inDiagnostics = false;
      diagnosticsClosed = true;
      continue;
    }
    if (inDiagnostics) {
      const type = /^  failureType: '([A-Za-z]+)'$/.exec(line)?.[1];
      if (failures.has(type)) record.failureType = type;
      const duration = /^  duration_ms: ([0-9]{1,6}(?:\.[0-9]{1,6})?)$/.exec(line)?.[1];
      if (duration !== undefined) record.duration = duration;
    } else if (diagnosticsClosed) {
      const match = /^# fundlix_native_cancel_phase ([a-z-]+) ([0-9]{1,6})$/.exec(line);
      if (match && phases.has(match[1])) {
        record.phase = match[1];
        record.elapsed = match[2];
      }
    }
  }
  return [...results].map(
    ([variant, r]) =>
      '  native_cancel variant=' +
      variant +
      ' failureType=' +
      r.failureType +
      ' duration_ms=' +
      r.duration +
      ' phase=' +
      r.phase +
      ' elapsed_ms=' +
      r.elapsed
  );
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length !== 3) throw Error();
    const lines = createInterface({
      input: createReadStream(process.argv[2]),
      crlfDelay: Infinity
    });
    for (const line of await summarizeNativeCancellation(lines)) console.log(line);
  } catch {
    // The caller preserves the original qualification failure, without printing
    // a path or error from this optional diagnostic.
    process.exitCode = 1;
  }
}
