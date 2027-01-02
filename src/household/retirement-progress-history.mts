import { digest } from '../portfolio-ledger/model.mts';
import { householdError } from './history.mts';
import { householdRetirementProgressPreview } from './retirement-progress-preview.mts';

type Progress = ReturnType<typeof householdRetirementProgressPreview>['progress'];

const hash = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);

export type RetirementProgressRecord = {
  kind: 'retirement-progress-confirmed';
  schemaVersion: 'household-retirement-progress-record@1';
  version: string;
  inputSha256: string;
  previewSha256: string;
  progress: Progress;
};

const invalid = () => householdError('INVALID', 'Invalid retirement progress record');
const revoked = () => householdError('REVOKED', 'Revoked');

function inputDigest(input: unknown) {
  const s = JSON.stringify(input);
  if (typeof s !== 'string' || Buffer.byteLength(s, 'utf8') > 16000)
    throw householdError('INVALID', 'Invalid retirement preview input');
  return digest(['household-retirement-progress-input@1', input]);
}

function binding(scope: string, inputSha256: string, previewSha256: string, progress: Progress) {
  return digest([
    'household-retirement-progress-record@1',
    scope,
    inputSha256,
    previewSha256,
    progress
  ]);
}

export function retirementProgressReview(input: unknown, scope: string) {
  const preview = householdRetirementProgressPreview(input);
  const inputSha256 = inputDigest(input);
  const previewSha256 = digest([
    'household-retirement-progress-preview@1',
    scope,
    inputSha256,
    preview.progress
  ]);
  return { ...preview, inputSha256, previewSha256 };
}

function checked(record: RetirementProgressRecord, scope: string) {
  if (
    record.kind !== 'retirement-progress-confirmed' ||
    record.schemaVersion !== 'household-retirement-progress-record@1' ||
    !hash(record.version) ||
    !hash(record.inputSha256) ||
    !hash(record.previewSha256) ||
    record.progress?.schemaVersion !== 'retirement-progress-result@1' ||
    record.previewSha256 !==
      digest([
        'household-retirement-progress-preview@1',
        scope,
        record.inputSha256,
        record.progress
      ]) ||
    record.version !== binding(scope, record.inputSha256, record.previewSha256, record.progress)
  )
    throw invalid();
  return record;
}

export function prepareRetirementProgressConfirmation(
  input: unknown,
  scope: string,
  reviewedSha256: string,
  records: readonly RetirementProgressRecord[],
  allowed: (version: string) => boolean
) {
  if (!hash(reviewedSha256)) throw householdError('CONFLICT', 'Wrong retirement progress preview');
  const inputSha256 = inputDigest(input);
  const prior = records.filter((r) => r.previewSha256 === reviewedSha256);
  if (prior.length > 1) throw invalid();
  if (prior.length === 1) {
    const record = prior[0];
    if (!allowed(record.version)) throw revoked();
    if (record.inputSha256 !== inputSha256)
      throw householdError('CONFLICT', 'Retirement progress input changed');
    return { record: checked(record, scope), duplicate: true };
  }
  const preview = retirementProgressReview(input, scope);
  if (preview.previewSha256 !== reviewedSha256)
    throw householdError('CONFLICT', 'Retirement progress preview changed');
  const version = binding(scope, preview.inputSha256, preview.previewSha256, preview.progress);
  if (!allowed(version)) throw revoked();
  if (records.some((r) => r.version === version)) throw invalid();
  const record: RetirementProgressRecord = {
    kind: 'retirement-progress-confirmed',
    schemaVersion: 'household-retirement-progress-record@1',
    version,
    inputSha256: preview.inputSha256,
    previewSha256: preview.previewSha256,
    progress: preview.progress
  };
  return { record, duplicate: false };
}

export function readRetirementProgressHistory(
  records: readonly RetirementProgressRecord[],
  scope: string,
  version: string,
  allowed: (version: string) => boolean
) {
  if (!allowed(version)) throw revoked();
  const found = records.filter((r) => r.version === version);
  if (found.length !== 1) throw invalid();
  return checked(found[0], scope);
}

export function listRetirementProgressHistory(
  records: readonly RetirementProgressRecord[],
  scope: string,
  allowed: (version: string) => boolean
) {
  const seen = new Set<string>();
  return records
    .filter((r) => allowed(r.version))
    .map((r) => {
      const checkedRecord = checked(r, scope);
      if (seen.has(r.version)) throw invalid();
      seen.add(r.version);
      return {
        version: checkedRecord.version,
        targetId: checkedRecord.progress.targetId,
        asOf: checkedRecord.progress.attribution.closingAsOf
      };
    });
}
