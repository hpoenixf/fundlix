// Cold-process policy substitution for one previously qualified synthetic
// route. Keep the archived configuration and provider module otherwise
// unchanged, and fail immediately on any attempted network call.
export function retireResponsesRoute(model) {
  return (
    'data:text/javascript,' +
    encodeURIComponent(`
    import { registerHooks } from 'node:module';
    import assert from 'node:assert/strict';
    globalThis.fetch = () => process.exit(92);
    registerHooks({
      load(url, ctx, next) {
        const result = next(url, ctx);
        if (!url.endsWith('/providers/openai-responses.mts')) return result;
        const old = 'const expected =';
        const source = Buffer.from(result.source).toString();
        assert.ok(source.includes(old));
        return { ...result, source: source.replace(old,
          "if ((gateway as Fields)?.model === " + JSON.stringify(${JSON.stringify(model)}) + ") return false; const expected =") };
      }
    });
  `)
  );
}
