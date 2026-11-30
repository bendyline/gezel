/**
 * Pins docbench's numbers and prompts byte for byte, so moving its mechanics into the shared
 * bench harness (evals/src/bench/) cannot shift a published score, interval or judge prompt.
 * The hashes were taken from the code as it stood before the extraction; a change here is a
 * change to published methodology and needs a new DOCBENCH_JUDGE_PROMPT_VERSION or pack version.
 */
import { createHash } from 'node:crypto';
import type { BenchCaseOutcome, BenchPackManifest } from '@bendyline/gezel/eval';
import { describe, expect, it } from 'vitest';
import { flattenMessages } from './cli-endpoint.ts';
import { matcherPrompt, matcherSchema, rubricPrompt, rubricSchema } from './judge.ts';
import { type CaseJudgement, assignBands, outcomeKey, scoreModel } from './score.ts';

const hash = (value: unknown) =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex');

const manifest: BenchPackManifest = {
  schemaVersion: 1,
  id: 'docbench',
  version: '0.3.0',
  families: [
    { id: 'review', label: 'Review', weight: 0.6 },
    { id: 'writing', label: 'Writing', weight: 0.4 },
  ],
  tasks: [
    {
      id: 'review-general',
      family: 'review',
      label: 'Review',
      description: '',
      trials: 1,
      scoring: { checks: 0.3, judge: 0.7 },
      judge: {
        rubricId: 'review-matcher@2',
        mode: 'matcher',
        axes: [{ id: 'helpfulness', label: 'Helpfulness', description: 'How much it helps.' }],
        matchWeight: 0.8,
        levels: true,
        instructions: 'Match findings against the key.',
      },
      cases: [0, 1, 2, 3].map((i) => ({ id: `doc-${i}`, label: `Doc ${i}` })),
    },
    {
      id: 'write-compose',
      family: 'writing',
      label: 'Compose',
      description: '',
      trials: 3,
      scoring: { checks: 0.4, judge: 0.6 },
      judge: {
        rubricId: 'writing@1',
        mode: 'rubric',
        axes: [
          { id: 'instructions', label: 'Instructions', description: 'Follows them.' },
          { id: 'quality', label: 'Quality', description: 'Well written.' },
        ],
        instructions: 'Judge the writing.',
      },
      cases: [0, 1, 2, 3, 4].map((i) => ({ id: `brief-${i}`, label: `Brief ${i}` })),
    },
  ],
};

function outcome(taskId: string, caseId: string, trial: number, n: number): BenchCaseOutcome {
  return {
    schemaVersion: 1,
    packVersion: '0.3.0',
    taskId,
    caseId,
    trial,
    seed: 1000 + trial,
    model: 'fixture',
    contextWindow: 32768,
    usable: n % 7 !== 3,
    checks: [
      { id: 'a', label: 'A', score: ((n * 37) % 100) / 100, weight: 2 },
      { id: 'b', label: 'B', score: ((n * 53) % 100) / 100, weight: 1 },
    ],
    artifact: { kind: 'markdown', content: `output ${n}` },
    judgeInput: { rubricId: 'x', context: `context ${n}` },
    calls: [
      {
        promptTokens: 100 + n,
        completionTokens: 40 + ((n * 11) % 90),
        finishReason: 'stop',
        ms: 1000,
      },
    ],
    error: n === 11 ? { class: 'infra', message: 'endpoint down' } : null,
    notes: [],
    ms: 1000,
  };
}

function round() {
  const outcomes: BenchCaseOutcome[] = [];
  const judgements = new Map<string, CaseJudgement>();
  let n = 0;
  for (let i = 0; i < 4; i += 1) {
    n += 1;
    const o = outcome('review-general', `doc-${i}`, 0, n);
    outcomes.push(o);
    judgements.set(outcomeKey(o), {
      rubricId: 'review-matcher@2',
      promptVersion: 2,
      judgeModel: 'claude-opus-5-5',
      official: true,
      axes: { helpfulness: (n * 3) % 11 },
      match: {
        found: n % 5,
        keyTotal: 6,
        valid: (n % 5) + 1,
        trivial: n % 2,
        wrong: n % 3 === 0 ? 1 : 0,
        levels: {
          low: { keyTotal: 2, found: Math.min(2, n % 3), valid: 1 },
          medium: { keyTotal: 2, found: Math.min(2, n % 2), valid: 1 },
          high: { keyTotal: 2, found: n % 5 > 2 ? 1 : 0, valid: n % 2 },
        },
      },
      reasons: 'r',
    });
  }
  for (let i = 0; i < 5; i += 1) {
    for (let trial = 0; trial < 3; trial += 1) {
      n += 1;
      const o = outcome('write-compose', `brief-${i}`, trial, n);
      outcomes.push(o);
      if (n % 9 !== 0) {
        judgements.set(outcomeKey(o), {
          rubricId: 'writing@1',
          promptVersion: 2,
          judgeModel: 'claude-opus-5-5',
          official: true,
          axes: { instructions: (n * 7) % 11, quality: (n * 5) % 11 },
          reasons: 'r',
        });
      }
    }
  }
  return { outcomes, judgements };
}

describe('docbench characterization', () => {
  it('scores a fixed round to the same numbers and intervals', () => {
    const { outcomes, judgements } = round();
    const result = scoreModel(manifest, outcomes, judgements, { iterations: 500, seed: 0x5eed });
    expect(hash(result)).toBe('f4cae2fb851c08add6e6da944352d37bdcd294c6b6f530522f6f491fa76cb9ac');
    const bands = assignBands([
      { id: 'a', score: result.docbench, ci: result.ci },
      { id: 'b', score: result.docbench - 30, ci: [result.ci[0] - 30, result.ci[1] - 30] as const },
    ]);
    expect([...bands.entries()]).toEqual([
      ['a', 1],
      ['b', 2],
    ]);
  });

  it('keeps the judge prompts and schemas', () => {
    const [review, writing] = manifest.tasks;
    const input = {
      rubricId: 'review-matcher@2',
      context: 'A short memo with two problems.',
      answerKey: [
        {
          id: 'date',
          quote: 'Friday, May 16',
          issue: 'Contradicts the plan.',
          level: 'high' as const,
        },
        { id: 'typo', quote: 'teh', issue: 'Typo.', level: 'low' as const },
      ],
      items: [
        { id: 'f1', text: 'Quote: "teh"\nMessage: typo' },
        { id: 'f2', text: 'Quote: "May 16"\nMessage: date clash' },
      ],
    };
    expect(hash(matcherPrompt(review!.judge!, input))).toBe(
      '294d68e92215e7b5acfb81041cd2d4a79584fbb20ea2ea0cc230e3997cbfcd17',
    );
    expect(hash(matcherSchema(review!.judge!, input))).toBe(
      'f758c7b46294bd3c287bf75e985a3cf30deffe57ed4e8dd9d75bebeed8d3f307',
    );
    const artifact = { kind: 'svg' as const, content: '<svg><text>Hi</text></svg>' };
    expect(
      hash(
        rubricPrompt(
          writing!.judge!,
          { rubricId: 'writing@1', context: 'Write a note.', reference: 'A note.' },
          artifact,
          true,
        ),
      ),
    ).toBe('549abce4c23bab199ff567089948182896d978bb5326b608a189d1efda4c2c2b');
    expect(hash(rubricSchema(writing!.judge!))).toBe(
      '1d620455e2c722971d9b170bb9156a9f172796b98dc58754b2211bfb5148bf37',
    );
  });

  it('flattens a conversation for a CLI the same way', () => {
    expect(
      hash(
        flattenMessages([
          { role: 'system', content: 'Be brief.' },
          { role: 'user', content: 'Write a title.' },
          { role: 'assistant', content: 'A title' },
          { role: 'user', content: [{ type: 'text', text: 'Shorter.' }] },
        ]),
      ),
    ).toBe('3975d61e693aaad7b09bb4be9d84981ccd47de90a66c3fbd6e2a14658c61948d');
  });
});
