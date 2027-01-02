// Cold-process policy substitution for one previously qualified synthetic
// route. Keep the archived configuration and provider module otherwise
// unchanged, and fail immediately on any attempted network call.
const deferredRetirementKey = 'fundlix.test.deferred-responses-retirement';
const deferredRetirement = Symbol.for(deferredRetirementKey);
export const inDeferredRetirementFixture = () => globalThis[deferredRetirement] === false;
export function enactDeferredRetirement() {
  if (!inDeferredRetirementFixture()) throw Error('deferred retirement fixture not armed');
  globalThis[deferredRetirement] = true;
}

export function retireResponsesRoute(model, { deferred = false } = {}) {
  return (
    'data:text/javascript,' +
    encodeURIComponent(`
    import { registerHooks } from 'node:module';
    import assert from 'node:assert/strict';
    globalThis.fetch = () => process.exit(92);
    const gate = ${JSON.stringify(deferred)}
      ? 'globalThis[Symbol.for(' + JSON.stringify(${JSON.stringify(deferredRetirementKey)}) + ')] === true && '
      : '';
    if (${JSON.stringify(deferred)}) globalThis[Symbol.for(${JSON.stringify(deferredRetirementKey)})] = false;
    registerHooks({
      load(url, ctx, next) {
        const result = next(url, ctx);
        if (!url.endsWith('/providers/responses-route-identity.mts')) return result;
        const old = 'const expected =';
        const source = Buffer.from(result.source).toString();
        assert.ok(source.includes(old));
        return { ...result, source: source.replace(old,
          "if (" + gate + "(gateway as Fields)?.model === " + JSON.stringify(${JSON.stringify(model)}) + ") return false; const expected =") };
      }
    });
  `)
  );
}
