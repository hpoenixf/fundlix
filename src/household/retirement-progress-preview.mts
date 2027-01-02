import { reviewRetirementProgress } from '../finance/planning/retirement-progress-review.mts';
import { householdError } from './history.mts';

export function householdRetirementProgressPreview(input: unknown) {
  try {
    const serialized = JSON.stringify(input);
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > 16000)
      throw Error('Invalid preview input');

    return {
      mode: 'manual-retirement-progress-preview' as const,
      persisted: false as const,
      progress: reviewRetirementProgress(input)
    };
  } catch {
    throw householdError('INVALID', 'Invalid retirement preview input');
  }
}

export type HouseholdRetirementProgressPreview = ReturnType<
  typeof householdRetirementProgressPreview
>;
