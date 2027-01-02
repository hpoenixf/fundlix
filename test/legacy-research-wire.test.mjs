import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createChatGateway } from '../src/providers/chat.mts';

// Captured from f0dbbdb3 before moving the historical Chat policy. No network or model.
const auth = { providerApproved: true, syntheticDataApproved: true, costApproved: true };
const user = { role: 'user', content: 'synthetic comparison' };
const tool = (name) => ({
  name,
  description: 'Synthetic',
  parameters: { type: 'object', properties: {} }
});
const first = [tool('read_page'), tool('select_research_intent')];
const settled = (intent) => [
  {
    role: 'assistant',
    calls: [{ id: 'a', name: 'select_research_intent', arguments: { intent } }]
  },
  {
    role: 'tool',
    callId: 'a',
    result: {
      callId: 'a',
      status: 'succeeded',
      value: { kind: 'auto-intent@1', intent }
    }
  }
];

const bad = [user, ...settled('deep')];
bad[2].result.status = 'unknown';

const modes = [
  { messages: [user], tools: first },
  { messages: [user, ...settled('deep')], tools: first },
  { messages: [user, ...settled('research')], tools: first },
  { messages: bad, tools: first },
  { messages: [user], tools: [tool('render_financial_chart')] },
  { messages: [user], tools: [] },
  { messages: [user], tools: first, finalOnly: true }
];

const profiles = [
  undefined,
  'standard-research@1',
  ...Array.from({ length: 4 }, (_, n) => 'deep-evidence@' + (n + 1)),
  ...Array.from({ length: 4 }, (_, n) => 'auto-intent@' + (n + 1))
];

const routes = [
  [
    'generic',
    {},
    'a0ae87a4c94905e3a555136666069cb07f5f9f886827fb7b7cc90d55ce717983',
    'a6bad967c3a6e7f27ae2956dd196f9e39fb2f2f8a5628ec3e913a90a2a3daae9'
  ],
  [
    'Go',
    {
      endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
      provider: 'opencode-go-owner'
    },
    'c145b5870d14647d57944f736fd0f0c9a19207890960b86bd91f3d8d5dba3cba',
    '904bad215e1f9b6e860de455dd63a522bce47f2189bd5862c0b2cbc49c03433a'
  ],
  [
    'direct DeepSeek',
    {
      endpoint: 'https://api.deepseek.com/chat/completions',
      provider: 'deepseek-direct',
      model: 'deepseek-flash'
    },
    'c0ca9743b3b4c4c902ef4f8f933499617fd92c89b5ff3af3593173b74a5622a3',
    '0d50809e8ef1e51bf543b0ab6dea16698afaa90cbbe5d8f1ec7e26dbc4bd1656'
  ]
];

for (const [name, route, plainSha, streamSha] of routes) {
  for (const stream of [false, true]) {
    test(`${name} legacy research wire bytes are preserved (stream=${stream})`, async () => {
      const bodies = [];

      for (const profile of profiles) {
        for (const input of modes) {
          let body;
          let requests = 0;
          const endpoint = route.endpoint ?? 'https://example.invalid/v1/chat/completions';

          const gateway = createChatGateway({
            endpoint,
            model: 'stub',
            apiKey: 'synthetic-not-a-credential',
            authorization: auth,
            researchProfile: profile,
            stream,
            ...route,
            fetchImpl: async (url, init) => {
              assert.equal(String(url), endpoint);
              requests++;
              body = init.body;

              if (stream)
                return new Response(
                  'data: {"choices":[{"index":0,"delta":{"content":"synthetic"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
                  { headers: { 'content-type': 'text/event-stream' } }
                );

              return Response.json({
                choices: [
                  {
                    message: { role: 'assistant', content: 'synthetic' },
                    finish_reason: 'stop'
                  }
                ]
              });
            }
          });

          const measured = gateway.inputBudget.measure(input);
          await gateway.next(input);

          assert.equal(requests, 1);
          assert.equal(measured, Buffer.byteLength(body));
          bodies.push(body);
        }
      }

      assert.equal(bodies.length, 70);
      assert.equal(
        createHash('sha256').update(JSON.stringify(bodies)).digest('hex'),
        stream ? streamSha : plainSha
      );
    });
  }
}

test('unknown legacy research profile still rejected before any transport', () => {
  assert.throws(
    () =>
      createChatGateway({
        endpoint: 'https://example.invalid/v1/chat/completions',
        model: 'stub',
        apiKey: 'synthetic-not-a-credential',
        authorization: auth,
        researchProfile: 'unknown@5',
        fetchImpl: () => {
          throw Error('unexpected synthetic dispatch');
        }
      }),
    /Invalid research profile/
  );
});
