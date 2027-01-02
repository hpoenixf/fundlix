// Owner memory ports and value constraints are shared by adapters.
// No persistence, recall implementation or host is loaded by this module.
export type OwnerMemorySource = {
  kind: 'manual' | 'conversation' | 'import';
  ref: string;
  label: string;
};
type MemorySource = OwnerMemorySource | { kind: 'legacy'; available: false; label: string };
export type OwnerMemoryRecord = {
  id: string;
  body: string;
  version: number;
  enabled: boolean;
  source: MemorySource;
  sha256: string;
  created_at?: Date | string | null;
  updated_at?: Date | string | null;
  operation?: 'created' | 'updated' | 'configured' | 'deleted' | 'migrated';
  recorded_at?: Date | string | null;
};
type MemoryEdit = { body?: unknown; enabled?: unknown };
export type MemorySelection = Pick<OwnerMemoryRecord, 'id' | 'version' | 'sha256'>;
export type ConversationRecallOrder = 'nearest@1' | 'diverse@1';
type OwnerConversationCapture = {
  ref: string;
  category: 'preference' | 'project-decision' | 'working-convention';
  confirmedSuggestion?: boolean;
  authorizeWrite?: () => Promise<boolean>;
};
export type OwnerConversationReceipt =
  | { status: 'saved' | 'already-saved'; id: string; version: number; sha256: string }
  | { status: 'disabled' | 'deleted' | 'changed' | 'not-authorized' };

export interface OwnerMemoryStore {
  readonly embeddingSpace: string;
  readonly conversationCaptureAvailable?: boolean;
  lookupConversationCapture?(
    workspace: string,
    body: unknown
  ): Promise<OwnerConversationReceipt | null>;
  captureConversation?(
    workspace: string,
    body: unknown,
    capture: OwnerConversationCapture
  ): Promise<OwnerConversationReceipt>;
  list(workspace: string): Promise<OwnerMemoryRecord[]>;
  get(workspace: string, id: string): Promise<OwnerMemoryRecord | null>;
  source(
    workspace: string,
    id: string
  ): Promise<{ id: string; version: number; source: MemorySource } | null>;
  history(workspace: string, id: string): Promise<OwnerMemoryRecord[]>;
  create(
    workspace: string,
    body: unknown,
    options?: { source?: unknown; enabled?: unknown }
  ): Promise<OwnerMemoryRecord>;
  edit(
    workspace: string,
    id: string,
    version: unknown,
    patch: MemoryEdit
  ): Promise<OwnerMemoryRecord | null>;
  update(
    workspace: string,
    id: string,
    version: unknown,
    body: unknown
  ): Promise<OwnerMemoryRecord | null>;
  configure(
    workspace: string,
    id: string,
    version: unknown,
    enabled: unknown
  ): Promise<OwnerMemoryRecord | null>;
  remove(workspace: string, id: string, version: unknown): Promise<boolean>;
  recall(
    workspace: string,
    query: unknown,
    options?: { conversation: true; order?: ConversationRecallOrder }
  ): Promise<OwnerMemoryRecord[]>;
  revalidate(workspace: string, entries: MemorySelection[]): Promise<OwnerMemoryRecord[]>;
}

export const ownerMemoryId = (id: unknown): id is string =>
  typeof id === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);

export const OWNER_MEMORY_BODY_LIMIT = 8 * 1024;
// Shared bound for the management list and callers that require a complete
// current-memory view. A full list is not proof there are no older records.
export const OWNER_MEMORY_LIST_LIMIT = 200;
