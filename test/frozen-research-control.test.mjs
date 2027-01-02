import assert from 'node:assert/strict';
import test from 'node:test';
import {
  RESEARCH_CONTROL,
  effectiveProfile,
  midrunIntentEnabled
} from '../src/research-project/control-policy.mts';
import { encodeOwnerRequestFrame } from '../src/human/owner-request.mts';

test('frozen research choice preserves revision, current request and historical scope', () => {
  const filing = 'annual report analysis';
  const ordinary = 'review fund';
  const frame = (current, previous) =>
    encodeOwnerRequestFrame(current, [
      {
        question: previous,
        answer: previous,
        questionTruncated: false,
        answerTruncated: false
      }
    ]);

  const revisions = [
    [undefined, 1],
    ['evidence-milestones@1', 2],
    ['research-needs@1', 3],
    ['research-analysis@1', 4],
    ['future-unknown@1', null]
  ];

  const questions = [
    [ordinary, false],
    [filing, true],
    ['年报分析', true],
    ['年报', false],
    [frame(ordinary, filing), false],
    [frame(filing, ordinary), true],
    ['x'.repeat(2001) + filing, false]
  ];

  let checked = 0;
  for (const researchDepth of [undefined, 'standard', 'auto', 'deep', 'future'])
    for (const researchControl of [undefined, RESEARCH_CONTROL, 'future-control'])
      for (const [researchProfileRevision, revision] of revisions)
        for (const [question, complex] of questions) {
          const frozen = {
            question,
            researchDepth,
            researchControl,
            researchProfileRevision
          };
          const controlled = researchControl === RESEARCH_CONTROL;
          const mode = controlled && researchDepth === 'auto' && complex ? 'deep' : researchDepth;

          const expected =
            revision === null
              ? undefined
              : mode === 'deep'
                ? `deep-evidence@${revision}`
                : mode === 'auto'
                  ? `auto-intent@${revision}`
                  : mode === 'standard' && researchProfileRevision === undefined
                    ? 'standard-research@1'
                    : undefined;

          assert.equal(effectiveProfile(frozen), expected);
          assert.equal(
            midrunIntentEnabled(frozen),
            controlled && researchDepth === 'auto' && !complex
          );
          checked++;
        }

  assert.equal(checked, 525);
});
