import { preparePostgresOwner } from '../postgres/async-transaction.mts';
import type { PostgresBinding } from '../postgres/owner-scope.mts';
import type { CapacityRow } from './contracts.mts';

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

// Shared capacity identity and read-only registration check. Readers need
// neither ticket dispatch nor the Runtime, while the writer uses the same
// row query and mismatch rules.
export const capacitySql = 'SELECT route_id, max_queue, capacity_limit FROM capacity WHERE id = 1';

export function validateCapacityGroup(
  group: CapacityRow,
  routeId: string,
  maxQueue: number,
  requestedCapacity?: number
) {
  if (
    group.route_id !== routeId ||
    group.max_queue !== maxQueue ||
    (requestedCapacity !== undefined &&
      group.capacity_limit !== null &&
      group.capacity_limit !== requestedCapacity)
  )
    fail('ADMISSION_GROUP_MISMATCH');
}

// Registration checks see the owner profile and its capacity group at one point in time.
export async function readPostgresAdmissionGroup(
  postgres: PostgresBinding,
  routeId: string,
  maxQueue = 8,
  requestedCapacity?: number
): Promise<CapacityRow> {
  let group: CapacityRow | undefined;
  await preparePostgresOwner(
    postgres,
    { kind: 'admission', profileVersion: 1, readOnly: true },
    async ({ query }) => {
      [group] = (await query<CapacityRow>(capacitySql)).rows;
      if (!group) fail('ADMISSION_OWNER_MISSING');
      validateCapacityGroup(group, routeId, maxQueue, requestedCapacity);
    }
  );
  if (!group) fail('ADMISSION_OWNER_MISSING');
  return group;
}
