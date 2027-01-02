import { selfReportPurchaseQuestion } from '../finance/portfolio-intent.mts';
import { createHash } from 'node:crypto';
import { withPostgresRuntimeScope } from '../postgres/async-transaction.mts';
import { createOwnerMemoryHandler } from './http.mts';
import { createOwnerMemoryStore } from './pg.mts';
import { OWNER_MEMORY_LIST_LIMIT, type OwnerMemoryRecord } from './contracts.mts';
import { previewImport } from './import-preview.mts';
import type { ImportHost } from './import.mts';
import { createImportReceiptStore, importReceiptTable } from './import-receipt.mts';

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
type SelfReportIntent = { kind: 'purchase' | 'preference'; anchors: readonly string[] };
function selfReportQuestion(question: string): SelfReportIntent | undefined {
  const text = question
    .normalize('NFKC')
    .trim()
    .replace(/[?？。]+$/, '');
  if (selfReportPurchaseQuestion(text))
    return {
      kind: 'purchase',
      anchors: /^what did i/i.test(text)
        ? ['I bought', 'I purchased']
        : ['我买了', '我买过', '我购买了', '我投资了']
    };
  if (/^我(?:更)?(?:喜欢|偏好)(?:什么|哪些)$/u.test(text))
    return { kind: 'preference', anchors: ['我喜欢', '我更喜欢', '我偏好'] };
  if (/^what do i (?:like|prefer)$/i.test(text))
    return { kind: 'preference', anchors: ['I like', 'I prefer'] };
}

// The existing explicit preference question already established intent. A
// third-person imported profile need not match its old first-person literal
// anchor. Only a unique, currently valid, confirmed communication import can
// supply a fallback; no topic search and no blanket style injection.
export function selectImportedCommunicationPreference(
  question: string,
  rows: readonly OwnerMemoryRecord[]
): OwnerMemoryRecord | undefined {
  // At the existing list bound, a hidden older conflicting preference may
  // still be enabled. Do not silently resolve ambiguity through pagination.
  if (selfReportQuestion(question)?.kind !== 'preference' || rows.length >= OWNER_MEMORY_LIST_LIMIT)
    return;
  const candidates = rows.filter((row) => {
    if (!row.enabled || row.source.kind !== 'import' || Buffer.byteLength(row.body) > 1024)
      return false;
    try {
      const reviewed = previewImport(row.body, ['communication'], []);
      return reviewed.length === 1 && reviewed[0].status === 'add' && reviewed[0].body === row.body;
    } catch {
      return false;
    }
  });
  return candidates.length === 1 ? candidates[0] : undefined;
}

// The account router has already selected one authenticated, pinned Project.
// Use the same server-derived partition for SQL policy and record identity.
export function accountMemory(
  connectionString: string,
  trustedOrigin: string,
  projectId: string,
  trustedAliases: readonly string[] = []
) {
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
      conversationAnchors: (question) => selfReportQuestion(question)?.anchors ?? []
    });
  const originalStore = makeStore({
    query: (sql, values) =>
      withPostgresRuntimeScope(connectionString, { scope }, (tx) => tx.query(sql, values))
  });
  const store: typeof originalStore = {
    ...originalStore,
    async recall(workspace, question, options) {
      const strict = await originalStore.recall(workspace, question, options);
      if (
        strict.length ||
        workspace !== scope ||
        typeof question !== 'string' ||
        !options?.conversation ||
        options.order === 'nearest@1' ||
        selfReportQuestion(question)?.kind !== 'preference'
      )
        return strict;
      try {
        const selected = selectImportedCommunicationPreference(
          question,
          await originalStore.list(workspace)
        );
        return selected ? [selected] : strict;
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
      return withPostgresRuntimeScope(connectionString, { scope }, (tx, tables) =>
        work({
          ...makeStore(tx),
          ...(tables.includes(importReceiptTable)
            ? { saveReceipt: createImportReceiptStore(tx).save }
            : {})
        })
      );
    },
    readReceipt(workspace, batch) {
      if (workspace !== scope) throw Error('OWNER_MEMORY_SCOPE_CHANGED');
      return withPostgresRuntimeScope(connectionString, { scope, readOnly: true }, (tx, tables) =>
        tables.includes(importReceiptTable)
          ? createImportReceiptStore(tx).read(workspace, batch)
          : undefined
      );
    }
  };
  // The account router selected this exact workspace. Only the server's
  // existing revalidation callback, never a Request header or body, can prove
  // that it is a currently authenticated, non-temporary import session.
  const sessions = new WeakMap<Request, () => Promise<boolean>>();
  const createHandler = (origin: string) =>
    createOwnerMemoryHandler({
      trustedOrigin: origin,
      store,
      memoryImport,
      async resolveSession(request) {
        const current = sessions.get(request);
        if (!current) return { role: 'owner', workspaceId: scope };
        return (await current()) ? { role: 'owner', workspaceId: scope, temporary: false } : null;
      }
    });
  // An alias shares the original scoped store/transaction and session map.
  // It does not start another workspace or widen a single handler's origin.
  const handlers = new Map(
    [trustedOrigin, ...trustedAliases].map((origin) => [origin, createHandler(origin)] as const)
  );
  const canonicalHandler = handlers.get(trustedOrigin)!;
  async function handle(request: Request, current?: () => Promise<boolean>) {
    if (current) sessions.set(request, current);
    try {
      return await (handlers.get(new URL(request.url).origin) ?? canonicalHandler)(request);
    } finally {
      sessions.delete(request);
    }
  }
  return { handle, store, scope };
}
