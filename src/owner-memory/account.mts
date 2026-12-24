import { createHash } from 'node:crypto';
import { withPostgresRuntimeScope } from '../postgres/async-transaction.mts';
import { createOwnerMemoryHandler } from './http.mts';
import { createOwnerMemoryStore } from './pg.mts';

// A local lexical index for owner-entered and conversational text. Never mix these features
// with a semantic encoder, or send the user's memory to a model on save.
const dimensions = 1024;
async function encode(text: string) {
  const chars = Array.from(text.normalize('NFKC').toLowerCase());
  const vector = Array<number>(dimensions).fill(0);
  for (let i = 0; i < chars.length; i++) {
    const token = chars[i] + (chars[i + 1] ?? '');
    const bin = createHash('sha256').update(token).digest().readUInt16BE() % dimensions;
    vector[bin]++;
  }
  return vector;
}

// A short question about an owner's earlier self-report can have low cosine
// similarity with the longer answer. Match only explicit autobiographical
// question forms and literal first-person anchors in the same account store.
function selfReportAnchors(question: string): readonly string[] {
  const text = question
    .normalize('NFKC')
    .trim()
    .replace(/[?？。]+$/, '');
  if (
    /^(?:请告诉我[，, ]*)?我(?:以前|曾经|之前)?(?:买了|买过|购买了|投资了)(?:什么|哪些|哪只(?:基金)?|哪种(?:基金)?)$/u.test(
      text
    )
  )
    return ['我买了', '我买过', '我购买了', '我投资了'];
  if (/^我(?:更)?(?:喜欢|偏好)(?:什么|哪些)$/u.test(text)) return ['我喜欢', '我更喜欢', '我偏好'];
  if (/^what did i (?:buy|purchase)$/i.test(text)) return ['I bought', 'I purchased'];
  if (/^what do i (?:like|prefer)$/i.test(text)) return ['I like', 'I prefer'];
  return [];
}

// The account router has already selected one authenticated, pinned Project.
// Use the same server-derived partition for SQL policy and record identity.
export function accountMemory(connectionString: string, trustedOrigin: string, projectId: string) {
  const scope = createHash('sha256')
    .update(JSON.stringify(['account-memory@1', projectId]))
    .digest('hex');
  const store = createOwnerMemoryStore({
    db: {
      query: (sql, values) =>
        withPostgresRuntimeScope(connectionString, { scope }, (tx) => tx.query(sql, values))
    },
    dimensions,
    embeddingSpace: 'account-char-bigram@1',
    embed: encode,
    captureEmbedLocal: encode,
    conversationAnchors: selfReportAnchors
  });
  const handle = createOwnerMemoryHandler({
    trustedOrigin,
    store,
    resolveSession: () => ({ role: 'owner', workspaceId: scope })
  });
  return { handle, store, scope };
}
