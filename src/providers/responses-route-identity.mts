// Exact active and historical Responses route identity checks, without a transport.
import { failoverRouteDescriptor } from './failover-plan.mts';
import type { Fields } from './contracts.mts';
const closed = (v: unknown): v is Fields =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
export const OPENAI_RESPONSES_MODEL = 'gpt-6.1-terra';
export const OWNER_OPENAI_PRIMARY_PROFILE = 'owner-openai-tools@1';
// Exact documented public snapshot, not a mutable alias. This is intentionally
// restricted to the new text-only route; PDF and fallback identities stay fixed.
const publicTextModel = 'gpt-5.4-mini-2026-03-17';
export const OPENAI_ASTRA_TEXT_MODEL = 'gpt-6.3-astra';
export const isComparisonModel = (model: unknown): model is string =>
  model === 'gpt-6-luna' || model === OPENAI_RESPONSES_MODEL || model === OPENAI_ASTRA_TEXT_MODEL;
export const isPinnedTextModel = (value: unknown) =>
  value === publicTextModel || value === OPENAI_ASTRA_TEXT_MODEL;
// Use the registered wire identity, not the failover policy. A primary Responses
// route never selects an alternate or consumes a Go credential.
const route = failoverRouteDescriptor('openai', { model: OPENAI_RESPONSES_MODEL });
export const OPENAI_RESPONSES_ENDPOINT = route.endpoint;
export const OPENAI_RESPONSES_CREDENTIAL_REF = route.credentialRef;

function sameRoute(gateway: unknown, model = route.model): gateway is Fields {
  return (
    closed(gateway) &&
    gateway.mode === 'live' &&
    gateway.protocol === route.protocol &&
    gateway.model === model &&
    gateway.provider === route.provider
  );
}

export function matchesOpenAIResponsesRoute(
  gateway: unknown,
  textRoute: 'default' | 'pinned-public' | 'astra' | 'comparison' = 'default'
) {
  const expected =
    textRoute === 'astra'
      ? OPENAI_ASTRA_TEXT_MODEL
      : textRoute === 'pinned-public'
        ? publicTextModel
        : OPENAI_RESPONSES_MODEL;
  return (
    closed(gateway) &&
    (textRoute === 'comparison'
      ? isComparisonModel(gateway.model) && sameRoute(gateway, gateway.model)
      : sameRoute(gateway, expected)) &&
    gateway.endpoint === route.endpoint &&
    gateway.apiKeyEnv === route.credentialRef &&
    gateway.stream !== true
  );
}

// Persisted v1 Project records retain the exact accepted wire identities at
// admission. A retired route is a historical fact, not authorization to send
// another request. Keep this compatibility reader separate from the active
// matchesOpenAIResponsesRoute policy and from gateway construction.
export function matchesRecordedOpenAIResponsesRoute(
  gateway: unknown,
  textRoute: Parameters<typeof matchesOpenAIResponsesRoute>[1] = 'default'
) {
  const models =
    textRoute === 'comparison'
      ? ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.3-astra']
      : textRoute === 'astra'
        ? ['gpt-6.3-astra']
        : textRoute === 'pinned-public'
          ? ['gpt-5.4-mini-2026-03-17']
          : ['gpt-6.1-terra'];
  return (
    (closed(gateway) &&
      gateway.mode === 'live' &&
      gateway.protocol === 'responses' &&
      gateway.provider === 'openai-direct' &&
      gateway.endpoint === 'https://api.openai.com/v1/responses' &&
      gateway.apiKeyEnv === 'ETF_OPENAI_API_KEY' &&
      gateway.stream !== true &&
      typeof gateway.model === 'string' &&
      models.includes(gateway.model)) ||
    matchesOpenAIResponsesRoute(gateway, textRoute)
  );
}

// Session stores the Project gateway version (a hash of the complete route),
// not the endpoint or credentials. Only the bound primary may resume opaque
// function-call context without a recorded switch to the backup gateway.
export function hasPrimaryResponsesBinding(bindings: unknown) {
  return (
    closed(bindings) &&
    closed(bindings.gateway) &&
    typeof bindings.gateway.version === 'string' &&
    ((/^project-[a-f0-9]{64}$/.test(bindings.gateway.version) && sameRoute(bindings.gateway)) ||
      (/^project-astra-public-sofr@[1]-[a-f0-9]{64}$/.test(bindings.gateway.version) &&
        sameRoute(bindings.gateway, OPENAI_ASTRA_TEXT_MODEL)))
  );
}
