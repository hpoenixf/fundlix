import type { State, Tool } from './contracts.mts';
import { RESEARCH_NEEDS_TOOL } from '../tools/research-needs-contract.mts';
import {
  RESEARCH_INTENT_TOOL,
  isDeepResearchNeedsActive,
  hasResearchEvidence,
  isAutoResearchProfile
} from '../tools/research-intent.mts';
import { projectResearchToolMenu, type ResearchToolMenu } from '../tools/research-tool-menu.mts';

type Turn = Readonly<{
  controlled: boolean;
  state: Pick<State, 'messages' | 'rounds'>;
  researchProfile: unknown;
  offerMidrunIntent: () => boolean;
  toolMenu?: ResearchToolMenu;
}>;

// Host registration, phase-specific limits and clarification checks have already
// narrowed this list. Never invent definitions, schemas or an alternate order.
export function projectTurnTools(
  eligible: readonly Tool[],
  { controlled, state, researchProfile, offerMidrunIntent, toolMenu }: Turn
) {
  // A genuine first-round native proposal explicitly requests one structured
  // compilation response. No new lookup or user-owned action is authorized
  // by this control; the same model turn can only return a final draft.
  const frames = state.messages;
  const first = frames.findIndex((message) => message.role === 'assistant');
  const proposal = frames[first];
  const call = proposal?.calls?.length === 1 ? proposal.calls[0] : null;
  const reply = frames[first + 1];
  const result = reply?.result;
  const value = result?.value as
    | {
        schemaVersion?: unknown;
        preview?: { kind?: unknown };
        compilation?: { contract?: unknown };
      }
    | undefined;
  const scheduleCompileOnly =
    state.rounds === 1 &&
    call?.name === 'propose_owner_schedule' &&
    reply?.role === 'tool' &&
    reply.callId === call.id &&
    result?.callId === call.id &&
    result.status === 'succeeded' &&
    result.dispatched === true &&
    value?.schemaVersion === 'owner-schedule-proposal@1' &&
    value.preview?.kind === 'draft' &&
    value.compilation?.contract === 'owner-schedule-compiled@1';
  if (scheduleCompileOnly) return { tools: [] as Tool[], rejects: () => true, scheduleCompileOnly };
  const keepIntent = () => {
    const automatic = isAutoResearchProfile(researchProfile);
    if (!controlled && !automatic) return true;
    if (state.rounds === 0) return !automatic || hasResearchEvidence(eligible);
    return controlled && offerMidrunIntent();
  };
  const selected = eligible.filter(
    ({ name }) =>
      (!['propose_owner_memory', 'propose_owner_schedule'].includes(name) || state.rounds === 0) &&
      (name !== RESEARCH_INTENT_TOOL || keepIntent()) &&
      (name !== RESEARCH_NEEDS_TOOL || isDeepResearchNeedsActive(researchProfile, state.messages))
  );
  const tools = toolMenu
    ? projectResearchToolMenu(selected, toolMenu, state.messages, {
        controlled,
        rounds: state.rounds
      })
    : selected;
  return {
    tools,
    scheduleCompileOnly: false,
    // A guessed name cannot resurrect a withdrawn tool. Preserve the Host's
    // existing unknown-tool handling and dedicated phase/budget refusals.
    rejects(name: string) {
      return (
        (toolMenu !== undefined || eligible.some((t) => t.name === name)) &&
        !tools.some((t) => t.name === name)
      );
    }
  };
}
