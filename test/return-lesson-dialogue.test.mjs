import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import {
  createResearchProject,
  inspectResearchTask,
  readResearchOutput,
  submitResearchTask,
  workResearchTask
} from '../src/research-project/project.mts';
import { encodeOwnerRequestFrame } from '../src/human/owner-request.mts';
import {
  openConversationMemoryGrant,
  ownerCaptureBinding
} from '../src/owner-memory/conversation-capture.mts';
import {
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../src/providers/chat.mts';
import { RETURN_LESSON_REVISION, RETURN_LESSON_TOOL } from '../src/finance/return-lesson.mts';

const approvals = { providerApproved: true, dataApproved: true, costApproved: true };
const config = {
  schemaVersion: 'research-project@1',
  gateway: {
    mode: 'live',
    protocol: 'chat-completions',
    provider: OPENCODE_GO_OWNER_PROVIDER,
    endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
    model: 'synthetic-model',
    apiKeyEnv: 'SYNTHETIC_ONLY'
  },
  capabilities: ['report'],
  toolMenu: 'on-demand@1'
};
const proposal = (id, returnsPercent) => ({
  role: 'assistant',
  tool_calls: [
    {
      type: 'function',
      id,
      function: {
        name: RETURN_LESSON_TOOL,
        arguments: JSON.stringify({
          mode: 'sequence',
          initialCapital: 100,
          period: 'year',
          returnsPercent
        })
      }
    }
  ]
});

test('ordinary Owner research dialogue consumes local lesson facts across a changed condition, with no real provider call', async (t) => {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/return-lesson-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  await createResearchProject({ directory: projectDir, config });
  const question = '为什么平均年收益 5%，两年还亏钱？请用 100 元和 +50%、−40% 复算。不要联网。';
  let previous = '';
  let memoryCalls = 0;
  for (const [runId, ask, returnsPercent, middle] of [
    ['original', question, [50, -40], 150],
    ['reverse', '如果调换顺序呢？', [-40, 50], 60]
  ]) {
    // The authenticated Owner Web host grants ordinary short follow-up turns
    // memory-capture capability; a pure lesson must coexist without using it.
    const scope = {
      role: 'owner',
      workspaceId: 'synthetic-workspace',
      conversationId: 'lesson',
      messageId: runId,
      surface: 'interactive-conversation',
      source: 'current-owner-message',
      temporary: false,
      attachment: false,
      privateRouteApproved: true,
      humanGenerated: true
    };
    const grant = openConversationMemoryGrant({
      scope,
      ownerText: ask,
      getCurrentScope: async () => scope,
      store: {
        conversationCaptureAvailable: true,
        async captureConversation() {
          memoryCalls++;
          assert.fail('lesson must not save memory');
        },
        async lookupConversationCapture() {
          memoryCalls++;
          assert.fail('lesson has no memory proposal to recover');
        }
      }
    });
    // The first example has currency amounts, an existing sensitive-data veto.
    // The ordinary follow-up does acquire a valid grant, as real Owner Web does.
    assert.equal(Boolean(grant), runId === 'reverse');
    const input = {
      projectDir,
      ...(grant ? { ownerMemoryCapture: grant } : {}),
      runId,
      question:
        runId === 'original'
          ? ask
          : encodeOwnerRequestFrame(ask, [
              { question, answer: previous, questionTruncated: false, answerTruncated: false }
            ]),
      sourceManifestSha256: null,
      authorization: approvals
    };
    await submitResearchTask(input);
    const admitted = await inspectResearchTask({ projectDir, runId });
    assert.equal(admitted.definition.returnLessonRevision, RETURN_LESSON_REVISION);
    assert.equal(admitted.definition.ownerMemoryCaptureBinding, ownerCaptureBinding(grant));
    let calls = 0;
    const result = await workResearchTask({
      projectDir,
      runId,
      apiKey: 'synthetic-fixture-value',
      ...(grant ? { ownerMemoryCapture: grant } : {}),
      async fetchImpl(url, { body }) {
        assert.equal(String(url), OPENCODE_GO_CURRENT_ENDPOINT);
        const modelInput = JSON.parse(body);
        const names = modelInput.tools.map((tool) => tool.function.name);
        assert.ok(names.includes(RETURN_LESSON_TOOL));
        assert.ok(!names.some((name) => name.startsWith('public_web_')));
        const observed = modelInput.messages.filter((message) => message.role === 'tool');
        let message;
        if (calls++ === 0) {
          assert.equal(names.includes('propose_owner_memory'), Boolean(grant));
          assert.equal(observed.length, 0);
          message = proposal('calculate-' + runId, returnsPercent);
        } else {
          assert.equal(observed.length, 1);
          const fact = JSON.parse(observed[0].content).value;
          assert.equal(fact.mode, 'sequence');
          assert.equal(fact.steps[0].closing, middle);
          assert.ok(Math.abs(fact.terminalCapital - 90) < 1e-10);
          message = {
            role: 'assistant',
            content: `合成：100 → ${fact.steps[0].closing} → ${fact.terminalCapital.toFixed(0)}；算术平均 ${fact.arithmeticMeanPercent.toFixed(0)}%，复合年收益 ${fact.geometricMeanReturnPercent.toFixed(2)}%，总体波动率 ${fact.populationStdDevPercent.toFixed(0)}%。`
          };
        }
        return Response.json({
          choices: [{ message, finish_reason: observed.length ? 'stop' : 'tool_calls' }],
          usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 }
        });
      }
    });
    assert.equal(calls, 2);
    assert.equal(result.run.status, 'completed');
    assert.deepEqual(result.run.rootUsage, { model: 2, tool: 1 });
    const output = await readResearchOutput({ projectDir, runId });
    assert.equal(output.publicationStatus, 'published');
    previous = output.answer.text;
    assert.match(previous, new RegExp(`100 → ${middle} → 90.*5%.*-5.13%.*45%`));
    const reopened = await inspectResearchTask({ projectDir, runId });
    assert.equal(reopened.definition.returnLessonRevision, RETURN_LESSON_REVISION);
    assert.equal(reopened.run.status, 'completed');
    assert.deepEqual(reopened.run.rootUsage, result.run.rootUsage);
    t.diagnostic('scripted model dialogue only: ' + previous);
  }
  assert.equal(memoryCalls, 0);
  // No default binding in unrelated tasks, and no hypothetical values guessed
  // when the question only gives volatility (no known win probability/payoff).
  await submitResearchTask({
    projectDir,
    runId: 'ordinary',
    question: '解释基金管理费。',
    sourceManifestSha256: null,
    authorization: approvals
  });
  const ordinary = await inspectResearchTask({ projectDir, runId: 'ordinary' });
  assert.equal(Object.hasOwn(ordinary.definition, 'returnLessonRevision'), false);
  await submitResearchTask({
    projectDir,
    runId: 'missing-distribution',
    question: '股票波动率 45%，凯利应该买几成？',
    sourceManifestSha256: null,
    authorization: approvals
  });
  const noGuess = await workResearchTask({
    projectDir,
    runId: 'missing-distribution',
    apiKey: 'synthetic-fixture-value',
    async fetchImpl(url, { body }) {
      assert.equal(String(url), OPENCODE_GO_CURRENT_ENDPOINT);
      assert.ok(JSON.parse(body).tools.some((tool) => tool.function.name === RETURN_LESSON_TOOL));
      return Response.json({
        choices: [
          {
            message: {
              role: 'assistant',
              content: '缺少胜率、盈亏分布，不能由波动率给出实盘仓位。'
            },
            finish_reason: 'stop'
          }
        ],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 }
      });
    }
  });
  assert.equal(noGuess.run.status, 'completed');
  assert.deepEqual(noGuess.run.rootUsage, { model: 1, tool: 0 });
  const noGuessOutput = await readResearchOutput({ projectDir, runId: 'missing-distribution' });
  assert.equal(noGuessOutput.publicationStatus, 'published');
  assert.match(noGuessOutput.answer.text, /缺少胜率、盈亏分布/);
});
