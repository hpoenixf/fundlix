import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';

const src = new URL('../src/', import.meta.url).href;
const allowed = new Set([
  src + 'research-project/recovery-observation.mts',
  src + 'runtime/ordered-delivery-contract.mts'
]);
const loaded = new Set();
const hook = registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith(src)) {
      assert.ok(allowed.has(url), 'Reading recovery status must not load ' + url.slice(src.length));
      loaded.add(url);
    }
    return nextLoad(url, context);
  }
});
const { classifyResearchRecovery, modelOutcomeUnknown } = await (async () => {
  try {
    return await import('../src/research-project/recovery-observation.mts');
  } finally {
    hook.deregister();
  }
})();

const now = 1000;
function run(snapshot = {}, overrides = {}) {
  return {
    runId: 'synthetic-run',
    rootId: 'synthetic-root',
    status: 'active',
    rootStatus: 'active',
    owner: null,
    leaseUntil: 0,
    rootUsage: { model: 2, tool: 1 },
    definition: { deadlineAt: now + 1 },
    snapshot: { phase: 'ready', cursor: 0, ...snapshot },
    ...overrides
  };
}
function check(input, expected, parts = []) {
  const original = structuredClone(input);
  const observation = classifyResearchRecovery(input, parts, now);
  assert.deepEqual([observation.action, observation.reason, observation.canResume], expected);
  assert.deepEqual(input, original, 'observation cannot change the original Run');
  assert.deepEqual(observation.usage, original.rootUsage);
  assert.notEqual(observation.usage, input.rootUsage);
  assert.equal(observation.implicitReplay, false);
  assert.equal(observation.refund, false);
  return observation;
}

test('cold recovery observation loads only its own native module and the persisted delivery contract', () => {
  assert.deepEqual(loaded, allowed);
  const result = check(run(), ['resume', 'original-checkpoint-safe', true]);
  assert.equal(result.schemaVersion, 'research-recovery@1');
  assert.equal(
    result.checkpointHash,
    createHash('sha256').update('{"cursor":0,"phase":"ready"}').digest('hex')
  );
  assert.equal(result.deliveredParts, 0);
  assert.equal(result.deliveredTail, null);
  assert.throws(() => classifyResearchRecovery(run(), [], -1), /INVALID_RECOVERY_OBSERVATION/);
});

test('recovery keeps cancellation, original lease and expiry distinct', () => {
  check(run({}, { rootStatus: 'cancelled' }), ['read-only', 'user-cancelled', false]);
  check(run({}, { status: 'completed' }), ['read-only', 'already-terminal', false]);
  const leased = check(run({}, { owner: 'synthetic-owner', leaseUntil: now + 1 }), [
    'wait-owner',
    'original-lease-active',
    false
  ]);
  assert.equal(leased.leaseUntil, now + 1);
  check(run({}, { owner: 'synthetic-owner', leaseUntil: now }), [
    'resume',
    'original-checkpoint-safe',
    true
  ]);
  check(run({}, { definition: { deadlineAt: now } }), [
    'settle-expiry',
    'original-deadline-expired',
    true
  ]);
  check(run({ phase: 'awaiting-response' }), [
    'await-response',
    'original-question-pending',
    false
  ]);
  check(run({ phase: 'future-phase' }), ['read-only', 'unsupported-checkpoint', false]);
});

test('unknown or partial effects never become a replayable result or a refund', () => {
  for (const snapshot of [{ phase: 'model-reserved' }, { gatewayOutcome: 'unknown' }]) {
    const input = run(snapshot);
    assert.equal(modelOutcomeUnknown(input.snapshot), true);
    check(input, ['read-only', 'model-outcome-unknown', false]);
  }
  assert.equal(modelOutcomeUnknown(run({ gatewayOutcome: 'settled' }).snapshot), false);
  for (const key of ['unknownEffects', 'partialEffects']) {
    check(run({ [key]: [{}] }), ['read-only', 'tool-outcome-unknown', false]);
    check(run({ [key]: [{}] }, { status: 'failed' }), [
      'read-only',
      'terminal-outcome-unknown',
      false
    ]);
  }
});

test('only a matching committed delivery receipt permits reconciliation observation', () => {
  const input = run({
    phase: 'tool-dispatched',
    proposal: { calls: [{ name: 'send_answer_part', id: 'call-one' }] }
  });
  const unknown = ['read-only', 'tool-outcome-unknown', false];
  check(input, unknown);
  check(input, unknown, [{ receipt: { callId: 'other-call', chainHash: 'a'.repeat(64) } }]);
  const receipt = { callId: 'call-one', chainHash: 'b'.repeat(64) };
  const result = check(
    input,
    ['reconcile-receipt', 'committed-local-delivery', true],
    [{ receipt }]
  );
  assert.equal(result.deliveredParts, 1);
  assert.equal(result.deliveredTail, receipt.chainHash);
  check(
    run({ ...input.snapshot, proposal: { calls: [{ name: 'read_page', id: 'call-one' }] } }),
    unknown,
    [{ receipt }]
  );
});
