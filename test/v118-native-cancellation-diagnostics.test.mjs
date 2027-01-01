import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeNativeCancellation } from '../scripts/acceptance/v118-native-cancellation-diagnostics.mjs';

const late =
  'native root cancellation fences a late Child result without another charge or publication';
const reserved =
  'native cancellation retains a debited PostgreSQL ordinal without an Admission ticket';
const summarize = (text) => summarizeNativeCancellation(text.trimEnd().split('\n'));
const failed = (name, reason, duration, details = '') =>
  [
    '# Subtest: ' + name,
    'not ok 1 - ' + name,
    '  ---',
    '  duration_ms: ' + duration,
    "  failureType: '" + reason + "'",
    '  error: |-',
    '    synthetic forbidden raw SQL or private value',
    '    failureType: testCodeFailure',
    '  code: ERR_TEST_FAILURE',
    '  ...',
    details
  ].join('\n');

test('native cancellation supplement distinguishes assertions, timeout and cancellation without raw TAP', async () => {
  for (const type of [
    'testCodeFailure',
    'testTimeoutFailure',
    'testAborted',
    'cancelledByParent',
    'testDidNotFinish'
  ]) {
    const result = await summarize(
      failed(
        reserved,
        type,
        '30001.123456',
        [
          '# fundlix_native_cancel_phase child-entered 16',
          '# fundlix_native_cancel_phase ordinal-reserved 42',
          '# tests 1',
          '# pass 0',
          '# fail 0',
          '# cancelled 1'
        ].join('\n')
      )
    );
    assert.deepEqual(result, [
      '  native_cancel variant=reserved-before-admission failureType=' +
        type +
        ' duration_ms=30001.123456 phase=ordinal-reserved elapsed_ms=42'
    ]);
  }
});

test('successful and unrelated tests stay silent; unknown and malformed diagnostics never leave TAP', async () => {
  const result = await summarize(
    [
      'ok 1 - ' + late,
      '# fundlix_native_cancel_phase cold-read 99',
      failed(
        'unrelated synthetic test',
        'testTimeoutFailure',
        '42',
        '# fundlix_native_cancel_phase child-entered 8'
      ),
      failed(
        late,
        'UnknownSecretFailure',
        '1e9',
        [
          '# fundlix_native_cancel_phase private-token 5',
          '# fundlix_native_cancel_phase ledger-read 1234567',
          '# fundlix_native_cancel_phase root-cancelled 75 raw-private-data',
          '# unrelated raw private message'
        ].join('\n')
      ),
      'ok 4 - unrelated successor',
      '# fundlix_native_cancel_phase cold-read 5',
      '1..4'
    ].join('\n')
  );
  assert.deepEqual(result, [
    '  native_cancel variant=late-child failureType=unknown duration_ms=unknown phase=unknown elapsed_ms=unknown'
  ]);
  assert.deepEqual(
    await summarize('ok 1 - ' + reserved + '\n# fundlix_native_cancel_phase cold-read 21'),
    []
  );
});
