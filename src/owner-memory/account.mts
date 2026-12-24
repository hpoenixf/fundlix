import { selfReportPurchaseQuestion } from '../gui/portfolio-intent.mts';
import { createHash } from 'node:crypto';
import { withPostgresRuntimeScope } from '../postgres/async-transaction.mts';
import { createOwnerMemoryHandler } from './http.mts';
import { createOwnerMemoryStore } from './pg.mts';
import type { ImportHost } from './import.mts';
import { selectAccountMemoryRecall } from './account-recall.mts';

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
  if (selfReportPurchaseQuestion(text))
    return /^what did i/i.test(text)
      ? ['I bought', 'I purchased']
      : ['我买了', '我买过', '我购买了', '我投资了'];
  if (/^我(?:更)?(?:喜欢|偏好)(?:什么|哪些)$/u.test(text)) return ['我喜欢', '我更喜欢', '我偏好'];
  if (/^what do i (?:like|prefer)$/i.test(text)) return ['I like', 'I prefer'];
  return [];
}

// The account router has already selected one authenticated, pinned Project.
// Use the same server-derived partition for SQL policy and record identity.
export function accountMemory(connectionString: string, trustedOrigin: string, projectId: string) {
  const scope = createHash('sha256')
    .update(JSON.stringify(['account-memory@1', projectId]))
    .digest('hex');
  // One encoding space and store implementation for hand-entered, captured,
  // imported and recalled preferences. The native restricted runtime owns the
  // transaction and its existing per-scope lock; no additional pool or schema.
  const makeStore = (db: Parameters<typeof createOwnerMemoryStore>[0]['db']) =>
    createOwnerMemoryStore({
      db,
      dimensions,
      embeddingSpace: 'account-char-bigram@1',
      embed: encode,
      captureEmbedLocal: encode,
      conversationAnchors: selfReportAnchors
    });
  const originalStore = makeStore({
    query: (sql, values) =>
      withPostgresRuntimeScope(connectionString, { scope }, (tx) => tx.query(sql, values))
  });
  const store: typeof originalStore = {
    ...originalStore,
    async recall(workspace, question, options) {
      if (workspace !== scope) throw Error('OWNER_MEMORY_SCOPE_CHANGED');
      // Preserve the existing trusted nearest-order rollback and ordinary
      // management queries. Supplemental selection is native conversation-only.
      const strict = await originalStore.recall(workspace, question, options);
      if (typeof question !== 'string' || !options?.conversation || options.order === 'nearest@1')
        return strict;
      try {
        // Both reads use the existing native scope transaction. The local pool
        // is bounded by the ordinary store and never becomes a provider prompt.
        // A failed supplemental read must not replace the original vector result.
        const pool = await originalStore.list(workspace);
        return selectAccountMemoryRecall(question, strict, pool);
      } catch {
        return strict;
      }
    }
  };
  const memoryImport: ImportHost = {
    // The management action is already an explicit, validated invocation of
    // exactly one deterministic template tool. There is no private-text or
    // paid-provider call needed to choose that template.
    chooseTool: async ({ tool }) => tool,
    withStore(workspace, work) {
      if (workspace !== scope) throw Error('OWNER_MEMORY_SCOPE_CHANGED');
      // Commit only confirmed SQL effects. If any SQL statement fails, the
      // existing native transaction rolls back and the handler fails closed.
      return withPostgresRuntimeScope(connectionString, { scope }, (tx) => work(makeStore(tx)));
    }
  };
  // The account router selected this exact workspace. Only the server's
  // existing revalidation callback, never a Request header or body, can prove
  // that it is a currently authenticated, non-temporary import session.
  const sessions = new WeakMap<Request, () => Promise<boolean>>();
  const handler = createOwnerMemoryHandler({
    trustedOrigin,
    store,
    memoryImport,
    async resolveSession(request) {
      const current = sessions.get(request);
      if (!current) return { role: 'owner', workspaceId: scope };
      return (await current()) ? { role: 'owner', workspaceId: scope, temporary: false } : null;
    }
  });
  async function handle(request: Request, current?: () => Promise<boolean>) {
    if (current) sessions.set(request, current);
    try {
      return await handler(request);
    } finally {
      sessions.delete(request);
    }
  }
  return { handle, store, scope };
}
