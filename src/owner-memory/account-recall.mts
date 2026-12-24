import { previewImport, scopes, type Scope } from './import-preview.mts';
import type { OwnerMemoryRecord } from './pg.mts';

// Conservative local evidence, not semantic classification. Use exact adjacent
// word segments from both sides, not a catalogue of user questions or entities.
// A short common word (or a hash-bin collision) alone cannot add a reference.
const segmenter = new Intl.Segmenter('und', { granularity: 'word' });
const maxWords = 4;
const maxSharedRecords = 3;
const referenceLimit = 3;
const normalized = (text: string) => text.normalize('NFKC').toLowerCase().trim();
const eligible = (row: OwnerMemoryRecord) => row.enabled && Buffer.byteLength(row.body) <= 1024;

function phrases(text: string, accepted?: ReadonlyMap<string, number>) {
  const groups: string[][] = [];
  let group: string[] = [];
  for (const part of segmenter.segment(normalized(text))) {
    if (part.isWordLike && /\p{L}/u.test(part.segment)) group.push(part.segment);
    else if (!/^\s*$/u.test(part.segment) && group.length) {
      groups.push(group);
      group = [];
    }
  }
  if (group.length) groups.push(group);
  const result = new Map<string, number>();
  for (const words of groups) {
    for (let start = 0; start < words.length - 1; start++)
      for (let end = start + 2; end <= Math.min(start + maxWords, words.length); end++) {
        const terms = words.slice(start, end);
        const key = terms.join('\u0001');
        if (accepted && !accepted.has(key)) continue;
        const han = terms.some((word) => /\p{Script=Han}/u.test(word));
        const length = Array.from(terms.join('')).length;
        const meaningful = terms.filter((word) => Array.from(word).length >= (han ? 2 : 3));
        if (meaningful.length >= 2 && length >= (han ? 5 : 8)) result.set(key, length);
      }
  }
  return result;
}

// A communication preference selected and confirmed during import is relevant
// to reply presentation. Reuse the original scope and sensitive/uncertainty
// review; an edited, mixed-topic, or unconfirmed-looking memory may not become
// a blanket instruction just because its source once was an import.
function confirmedImport(row: OwnerMemoryRecord, allowed: readonly Scope[]) {
  if (row.source.kind !== 'import') return false;
  try {
    const reviewed = previewImport(row.body, allowed, []);
    return reviewed.length === 1 && reviewed[0].status === 'add' && reviewed[0].body === row.body;
  } catch {
    return false;
  }
}

// Both inputs are already read through the identical authenticated Account
// workspace and local PostgreSQL store. Do not return the pool to a provider.
// The caller still revalidates the exact record IDs, versions and body hashes.
export function selectAccountMemoryRecall(
  question: string,
  strict: readonly OwnerMemoryRecord[],
  pool: readonly OwnerMemoryRecord[]
): OwnerMemoryRecord[] {
  const original = strict.filter(eligible);
  const current = pool.filter(eligible);
  const communication = new Map<string, OwnerMemoryRecord>();
  for (const row of [...original, ...current])
    if (confirmedImport(row, ['communication'])) {
      const key = normalized(row.body);
      if (!communication.has(key)) communication.set(key, row);
    }
  const isCommunication = (row: OwnerMemoryRecord) =>
    row.source.kind === 'import' && communication.has(normalized(row.body));
  // Without a specific original match, do not arbitrarily resolve multiple
  // potentially contradictory reply preferences; select only a unique one.
  const style =
    original.find(isCommunication) ??
    (communication.size === 1 ? communication.values().next().value : undefined);
  const topicLimit = referenceLimit - (style ? 1 : 0);
  const selected: OwnerMemoryRecord[] = [];
  const ids = new Set<string>();
  const bodies = new Set<string>();
  function take(row: OwnerMemoryRecord) {
    const key = normalized(row.body);
    if (selected.length >= topicLimit || ids.has(row.id) || bodies.has(key) || isCommunication(row))
      return false;
    ids.add(row.id);
    bodies.add(key);
    selected.push(row);
    return true;
  }
  // The existing strict vector/anchor admission and diversity order take
  // precedence. Never lower that relevance threshold for other rows.
  original.forEach(take);
  if (selected.length < topicLimit) {
    const query = phrases(question);
    const frequency = new Map<string, number>();
    const candidates = current
      .filter((row) => !isCommunication(row) && confirmedImport(row, scopes))
      .map((row) => {
        const hits = phrases(row.body, query);
        for (const key of hits.keys()) frequency.set(key, (frequency.get(key) ?? 0) + 1);
        return { row, hits };
      });
    const ranked = candidates
      .flatMap(({ row, hits }) => {
        const best = [...hits]
          .filter(([key]) => (frequency.get(key) ?? Infinity) <= maxSharedRecords)
          .sort((a, b) => b[1] / frequency.get(b[0])! - a[1] / frequency.get(a[0])!)[0];
        return best ? [{ row, key: best[0], score: best[1] / frequency.get(best[0])! }] : [];
      })
      .sort((a, b) => b.score - a.score);
    const topics = new Set<string>();
    for (const row of ranked) {
      // Supplemental matches of the same exact topic should not crowd out a
      // second distinct topic. Original MMR selection remains unchanged.
      if (topics.has(row.key)) continue;
      if (ids.has(row.row.id) || take(row.row)) topics.add(row.key);
      if (selected.length >= topicLimit) break;
    }
  }
  return style ? [...selected, style] : selected;
}
