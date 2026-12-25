// Read model for an already-authorized management surface. Its callers must
// enforce ownership before loading any of the three backing sources.
type Once = Readonly<{
  definition: { runId: string; schedule: { timeZone: string; scheduledInstant: string } };
  schedule: { state: string };
}>;
type History = readonly { date: string; status: string; questionRevision?: number }[];
type Watch = Readonly<{
  id: string;
  enabled: boolean;
  archived?: boolean;
  canArchive?: boolean;
  localTime: string;
  timeZone: string;
  requiresReview?: boolean;
  digestEnabled?: boolean;
  digestConfirmed?: boolean;
  emailEnabled?: boolean;
  emailConfirmed?: boolean;
  questionRevision?: number;
  history?: History;
}>;
type Digest = Readonly<{
  enabled: boolean;
  available: boolean;
  requiresConfirmation?: boolean;
  localTime?: string | null;
  history?: History;
}>;
export type ManagementSources = Readonly<{
  once: { items: readonly Once[] };
  watch?: { items?: readonly Watch[]; autorun?: boolean; timeZone: string; digest?: Digest } | null;
}>;
type Item = { id: string; timeZone: string; questionRevision?: number } & (
  | {
      kind: 'once';
      state: string;
      scheduledAt: string;
      email: 'not-configured';
      latest?: NonNullable<ReturnType<typeof recent>>;
      capabilities: { cancel: boolean };
    }
  | ({
      localTime: string;
      capabilities: { edit: boolean; delete?: boolean };
      latest: ReturnType<typeof recent>;
    } & (
      | {
          kind: 'daily-watch';
          state: 'paused' | 'needs-review' | 'enabled' | 'autorun-off';
          email: 'in-digest' | 'needs-confirmation' | 'off' | 'enabled';
        }
      | {
          kind: 'daily-digest';
          state: 'paused' | 'needs-review' | 'enabled' | 'delivery-unavailable';
          email: 'digest' | 'off';
        }
    ))
);

export function scheduleManagementView({ once, watch }: ManagementSources) {
  const items = once.items.map<Item>(({ definition, schedule }) => ({
    kind: 'once',
    id: definition.runId,
    state: schedule.state,
    timeZone: definition.schedule.timeZone,
    scheduledAt: definition.schedule.scheduledInstant,
    email: 'not-configured',
    capabilities: { cancel: schedule.state === 'confirmed' }
  }));
  for (const item of watch?.items ?? []) {
    if (item.archived) continue;
    items.push({
      kind: 'daily-watch',
      id: item.id,
      state: !item.enabled
        ? 'paused'
        : item.requiresReview
          ? 'needs-review'
          : watch?.autorun
            ? 'enabled'
            : 'autorun-off',
      localTime: item.localTime,
      timeZone: item.timeZone,
      email: item.digestEnabled
        ? item.digestConfirmed
          ? 'in-digest'
          : 'needs-confirmation'
        : !item.emailEnabled
          ? 'off'
          : item.emailConfirmed
            ? 'enabled'
            : 'needs-confirmation',
      capabilities: { edit: true, ...(item.canArchive === true ? { delete: true } : {}) },
      ...(knownRevision(item.questionRevision) ? { questionRevision: item.questionRevision } : {}),
      latest: recent(item.history, item.questionRevision)
    });
  }
  const digest = watch?.digest;
  if (watch && digest?.localTime != null) {
    items.push({
      kind: 'daily-digest',
      id: 'daily-digest',
      state: !digest.enabled
        ? 'paused'
        : digest.requiresConfirmation
          ? 'needs-review'
          : digest.available
            ? 'enabled'
            : 'delivery-unavailable',
      localTime: digest.localTime,
      timeZone: watch.timeZone,
      email: digest.enabled ? 'digest' : 'off',
      capabilities: { edit: digest.available === true },
      latest: recent(digest.history)
    });
  }
  return { schemaVersion: 'schedule-management-view@1' as const, items };
}

// Account-backed one-time watches already have a scoped occurrence history. Expose
// the same public date/state pair as daily watches, never the rest of an occurrence.
export function accountOnceScheduleItem(item: Watch, scheduledDay: string, today: string): Item {
  const last = item.history?.[0];
  const latest = recent(item.history, item.questionRevision);
  return {
    kind: 'once',
    id: item.id,
    timeZone: item.timeZone,
    scheduledAt: scheduledDay + ' ' + item.localTime,
    state:
      last?.status ??
      (!item.enabled
        ? 'cancelled'
        : item.requiresReview
          ? 'needs-review'
          : scheduledDay < today
            ? 'missed'
            : 'confirmed'),
    ...(latest?.date ? { latest } : {}),
    ...(knownRevision(item.questionRevision) ? { questionRevision: item.questionRevision } : {}),
    email: 'not-configured',
    capabilities: { cancel: item.enabled && !last && scheduledDay >= today }
  };
}

function knownRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function recent(history: History | undefined, currentQuestionRevision?: number) {
  const latest = history?.[0];
  // A revision belongs to the recorded research question, not to the current
  // task configuration or a guessed label. Digests have no question revision.
  return latest
    ? {
        date: latest.date,
        state: latest.status,
        ...(knownRevision(currentQuestionRevision) && knownRevision(latest.questionRevision)
          ? { questionRevision: latest.questionRevision }
          : {})
      }
    : null;
}
