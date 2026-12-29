import type { TaskRef } from './contracts.mts';
import {
  inspectResearchTask,
  readResearchDelivery,
  readResearchOutput,
  workResearchTask,
  inspectResearchCapacity
} from './project.mts';
import { deliveryCanonical } from '../runtime/ordered-delivery-contract.mts';
import { classifyResearchRecovery, type DeliveryTail } from './recovery-observation.mts';

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

export async function inspectResearchRecovery({
  projectDir,
  runId,
  now = Date.now()
}: TaskRef & { now?: number }) {
  const { run } = await inspectResearchTask({ projectDir, runId });
  if (!run) fail('RECOVERY_RUN_NOT_MATERIALIZED');
  const delivery = await readResearchDelivery({ projectDir, runId });
  const recovery = classifyResearchRecovery(run, delivery.parts as readonly DeliveryTail[], now);
  const capacity = await inspectResearchCapacity({ projectDir, runId });
  return { recovery, delivery, capacity };
}

export async function resumeResearchDelivery({
  projectDir,
  runId,
  ...controls
}: Parameters<typeof workResearchTask>[0]) {
  const before = await inspectResearchRecovery({ projectDir, runId });
  if (!before.recovery.canResume) return { resumed: false, ...before };
  const result = await workResearchTask({ projectDir, runId, ...controls });
  const after = await inspectResearchRecovery({ projectDir, runId });
  // A prior immutable ordinal must survive every transition, including a
  // terminal error returned by the original engine.
  if (
    before.delivery.parts.some(
      (part: unknown, i: number) =>
        deliveryCanonical(part) !== deliveryCanonical(after.delivery.parts[i])
    )
  )
    fail('RECOVERY_DELIVERY_CHANGED');
  const workerStatus = 'workerStatus' in result ? result.workerStatus : undefined;
  return {
    resumed: workerStatus !== 'busy',
    workerStatus,
    before: before.recovery,
    ...after
  };
}

export async function readResearchRecoveryOutput({ projectDir, runId }: TaskRef) {
  const observation = await inspectResearchRecovery({ projectDir, runId });
  let output = null;
  try {
    output = await readResearchOutput({ projectDir, runId });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'PROJECT_REPORT_NOT_READY') throw error;
  }
  return { ...observation, output };
}
