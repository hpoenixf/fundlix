import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

test('historical and current Project configuration can be validated without provider transports', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
        import assert from 'node:assert/strict';
        import { registerHooks } from 'node:module';
        const [entry, plannerEntry, readerEntry, ...forbidden] = process.argv.slice(1);
        registerHooks({
          load(url, context, nextLoad) {
            assert.ok(!forbidden.includes(url), 'unexpected provider transport import: ' + url);
            return nextLoad(url, context);
          }
        });
        const { validateResearchConfig, validateRecordedResearchConfig } = await import(entry);
        const { failoverRouteDescriptor, prepareModelFailoverPlan } = await import(plannerEntry);
        const { readRecordedProjectRecord } = await import(readerEntry);
        assert.equal(typeof readRecordedProjectRecord, 'function');
        const fixture = {
          schemaVersion: 'research-project@1',
          gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'synthetic' },
          capabilities: ['report']
        };
        assert.deepEqual(validateResearchConfig(fixture), validateRecordedResearchConfig(fixture));
        const route = failoverRouteDescriptor('openai', { model: 'gpt-5.4-mini-2026-03-17' });
        const saved = {
          schemaVersion: 'research-project@1',
          gateway: {
            mode: 'live', provider: route.provider, protocol: route.protocol,
            endpoint: route.endpoint, model: route.model, apiKeyEnv: route.credentialRef,
            maxOutputTokens: 256
          },
          openAIResponsesProfile: 'text-only-pinned@1',
          capabilities: ['report'],
          limits: { maxRounds: 1, model: 1, maxTools: 1, tool: 1, timeoutMs: 15000 }
        };
        assert.deepEqual(validateResearchConfig(saved), validateRecordedResearchConfig(saved));
        assert.throws(() => validateResearchConfig({
          ...saved, gateway: { ...saved.gateway, model: 'unknown-synthetic-model' }
        }));
        assert.throws(() => validateRecordedResearchConfig({
          ...saved, gateway: { ...saved.gateway, model: 'unknown-synthetic-model' }
        }));
        assert.equal(prepareModelFailoverPlan(undefined), null);
        assert.equal(failoverRouteDescriptor('mimo').group, failoverRouteDescriptor('deepseek').group);
      `,
      new URL('../src/research-project/config.mts', import.meta.url).href,
      new URL('../src/providers/failover-plan.mts', import.meta.url).href,
      new URL('../src/research-project/project-reader.mts', import.meta.url).href,
      ...['chat', 'openai-responses', 'gemini-free'].map(
        (name) => new URL('../src/providers/' + name + '.mts', import.meta.url).href
      )
    ],
    { encoding: 'utf8', timeout: 10000, env: {} }
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
