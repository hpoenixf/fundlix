import { readProgressWindow, type ProgressRun } from '../conversation/progress.mts';
import { dirname, resolve } from 'node:path';
import { readTimeline } from '../runtime/observe.mts';
import { isReasoningEffort } from '../providers/chat.mts';

import type { StoredSource } from '../artifacts/result-store.mts';
import { sha256 } from '../artifacts/source.mts';
import { readConversationTurn, readConversationMessage } from '../conversation/service.mts';
import {
  readResearchIntent,
  isAutoResearchProfile,
  isDeepResearchProfile,
  readDeepResearchProgress
} from '../tools/research-intent.mts';

type TimelineEntry = {
  runId?: string;
  rootId?: string;
  sequence?: number;
  type?: string;
  reasoningEffort?: string;
};
export type EffortReceipt = {
  requested: string;
  serialized: string | null;
  providerAdoption: 'unconfirmed';
};
export async function readGuiReasoningEffort(
  projectDir: string,
  run: ProgressRun | null | undefined,
  requested: unknown
): Promise<EffortReceipt | undefined> {
  if (typeof requested !== 'string' || !isReasoningEffort(requested)) return undefined;
  const result: EffortReceipt = { requested, serialized: null, providerAdoption: 'unconfirmed' };
  if (
    typeof run?.directory !== 'string' ||
    dirname(resolve(run.directory)) !== resolve(projectDir, 'outputs') ||
    run.definition?.config?.reasoningEffort !== requested
  )
    return result;
  try {
    const { entries }: { entries: readonly TimelineEntry[] } = await readTimeline(run.directory);
    if (
      entries.some(
        (e) =>
          e.type === 'model_proposal' &&
          e.runId === run.runId &&
          e.rootId === run.rootId &&
          Number.isSafeInteger(e.sequence) &&
          e.reasoningEffort === requested
      )
    )
      result.serialized = requested;
  } catch {
    /* No readable evidence is not proof of serialization. */
  }
  return result;
}

export async function readGuiResearchProgress(
  projectDir: string,
  run: ProgressRun | null | undefined
) {
  return {
    schemaVersion: 'gui-research-progress@1' as const,
    ...(await readProgressWindow(projectDir, run))
  };
}

type Outlook = {
  kind?: string;
  publicationStatus?: string | null;
  answer?: { text?: string; warning?: string };
  publication?: { content?: { text?: string }; receipt?: { revision?: number } };
  report?: { text: string; sha256: string } | null;
  deliveryWarning?: string;
  revision?: {
    revisionId: string;
    sources?: readonly {
      sourceId: string;
      text: string;
      sha256: string;
      page?: number;
      pdf?: StoredSource['pdf'];
    }[];
  } | null;
};

type ConversationTurn = NonNullable<Awaited<ReturnType<typeof readConversationTurn>>>;
type ResearchInput = Pick<ConversationTurn['input'], 'researchDepth'>;
type ResearchRun = NonNullable<ConversationTurn['task']>['run'];
type MessageRef = Parameters<typeof readConversationTurn>[0];

// Only the verified output already opened for this turn is delivery evidence.
const readableDelivery = (output: ReturnType<typeof projectedOutput> | null) =>
  Boolean(output?.answer || output?.report?.text);
export function projectedOutput(output: Outlook, feedback = false) {
  const answer = output.answer ?? output.publication?.content;
  return {
    kind: output.kind,
    publicationStatus: output.publicationStatus ?? null,
    answer: answer?.text ?? null,
    ...(feedback &&
    output.publicationStatus === 'published' &&
    answer?.text &&
    answer.text === output.publication?.content?.text &&
    output.publication.receipt?.revision
      ? {
          feedbackTarget: {
            revision: output.publication.receipt.revision,
            bodySha256: sha256(answer.text)
          }
        }
      : {}),
    report: output.report
      ? {
          text: output.report.text,
          sha256: output.report.sha256,
          revisionId: output.revision?.revisionId
        }
      : null,
    sources:
      output.revision?.sources?.map(({ sourceId, text, sha256, page, pdf }) => ({
        sourceId,
        text,
        sha256,
        ...(pdf ? { pdfPage: page } : {})
      })) ?? [],
    warning: output.deliveryWarning ?? output.answer?.warning ?? null
  };
}

function observedResearchRoute(input: ResearchInput, run: ResearchRun | null | undefined) {
  if (!run) return null;
  if (
    input.researchDepth === 'auto' &&
    run.definition?.config?.researchControl === 'research-control@1' &&
    isDeepResearchProfile(run.definition.config.researchProfile)
  )
    return 'deep';
  if (
    input.researchDepth === 'auto' &&
    isAutoResearchProfile(run.definition?.config?.researchProfile)
  ) {
    const adopted = readResearchIntent(run.snapshot?.messages ?? []);
    return adopted !== 'direct' ? adopted : run.status === 'completed' ? 'direct' : null;
  }
  const mode = input.researchDepth,
    profile = run.definition?.config?.researchProfile;
  if (!(
    (mode === 'deep' && isDeepResearchProfile(profile)) ||
    (mode === 'standard' && profile === 'standard-research@1')
  ))
    return null;
  return run.status === 'completed' ||
    run.snapshot?.proposal ||
    run.snapshot?.messages?.some((m) => m.role === 'assistant' && m.calls?.length)
    ? mode
    : null;
}

// The overview and the progress endpoint share exactly the same original
// intent and terminal evidence projection. This performs no reads or effects.
export function projectGuiResearchState(
  input: ResearchInput,
  run: ResearchRun | null | undefined,
  output: ReturnType<typeof projectedOutput> | null = null
) {
  return {
    effectiveResearchIntent: observedResearchRoute(input, run),
    deepProgress: readDeepResearchProgress(
      run?.definition?.config?.researchProfile,
      run?.snapshot,
      { deliveryReadback: run?.status === 'completed' && readableDelivery(output) }
    )
  };
}

// The route admits one original turn in the host's already selected workspace.
// Only a completed deep Run with unverified delivery reads its original output.
export async function readGuiConversationProgress(ref: MessageRef) {
  const turn = await readConversationTurn(ref);
  if (!turn) return null;
  const run = turn.task?.run ?? null;
  const timeline = await readGuiResearchProgress(ref.projectDir, run);
  let state = projectGuiResearchState(turn.input, run);
  if (run && state.deepProgress?.phase === 'delivery-unverified') {
    try {
      const view = await readConversationMessage(ref);
      const output = projectedOutput(view.output);
      if (readableDelivery(output)) state = projectGuiResearchState(turn.input, run, output);
    } catch {
      /* A terminal Run by itself does not prove readable delivery. */
    }
  }
  const { effectiveResearchIntent: researchIntent, deepProgress } = state;
  return {
    ...timeline,
    ...(researchIntent && researchIntent !== 'direct' ? { researchIntent } : {}),
    ...(deepProgress ? { deepProgress } : {})
  };
}
