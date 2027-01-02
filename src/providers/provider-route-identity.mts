// Pinned provider identities. These describe a route, not its authorization or availability.
export type EffortRoute = Readonly<{
  provider?: string;
  endpoint?: string;
  model?: string;
  protocol?: string;
  mode?: string;
}>;
export const GO_DEEPSEEK_MODEL = 'deepseek-v4.1-flash';
export const GO_MIMO_MODEL = 'mimo-v2.6-flash';
export const GO_GLM_MODEL = 'glm-5.3-flash';
export const OPENCODE_GO_OWNER_PROVIDER = 'opencode-go-owner';
export const OPENCODE_GO_CURRENT_ENDPOINT =
  'https://opencode.ai/inference/go/openai/v1/chat/completions';
export const GO_GLM_EFFORT_PREVIEW = 'opencode-go-glm-5.3-flash-preview@1';
export function matchesGoGlmEffortRoute({ provider, endpoint, model, protocol }: EffortRoute = {}) {
  return (
    provider === OPENCODE_GO_OWNER_PROVIDER &&
    endpoint === OPENCODE_GO_CURRENT_ENDPOINT &&
    model === 'glm-5.3-flash' &&
    protocol === 'chat-completions'
  );
}
export const GEMINI_FREE_MODEL = 'gemini-4-hydrogen';
export const GEMINI_FREE_MODEL_ALTERNATE = 'gemini-3.8-flash';
export const OPENAI_RESPONSES_WIRE_IDENTITY = Object.freeze({
  provider: 'openai-direct',
  protocol: 'responses',
  endpoint: 'https://api.openai.com/v1/responses',
  credentialRef: 'ETF_OPENAI_API_KEY',
  group: 'openai-direct'
} as const);
