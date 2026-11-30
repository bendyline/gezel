import { describe, expect, it } from 'vitest';
import {
  BENCH_EVENT_PREFIX,
  BenchCaseOutcomeSchema,
  BenchPackManifestSchema,
  parseBenchEventLine,
} from './bench-pack.js';

/** Shaped like DocBlocks' `docbench-pack describe`, trimmed to one task. */
const manifest = {
  schemaVersion: 1,
  id: 'docbench',
  version: '0.1.0',
  families: [
    { id: 'review', label: 'Review and feedback', weight: 0.25 },
    { id: 'writing', label: 'Writing and rewriting', weight: 0.75 },
  ],
  tasks: [
    {
      id: 'review-resume',
      family: 'review',
      label: 'Resume feedback',
      description: 'The Review panel in its Resume style.',
      trials: 1,
      scoring: { checks: 0.15, judge: 0.85 },
      judge: {
        rubricId: 'review-matcher@1',
        mode: 'matcher',
        matchWeight: 0.8,
        instructions: 'Match findings against the answer key.',
        axes: [{ id: 'helpfulness', label: 'Helpfulness', description: 'How much it helps.' }],
      },
      cases: [{ id: 'junior-developer', label: 'junior developer' }],
    },
  ],
};

const outcome = {
  schemaVersion: 1,
  packVersion: '0.1.0',
  taskId: 'review-resume',
  caseId: 'junior-developer',
  trial: 0,
  seed: 1000,
  model: 'llama-cpp:lfm3-1.7b-q4',
  contextWindow: 262144,
  usable: true,
  checks: [
    { id: 'readable', label: 'The panel could read the review', score: 1, weight: 2 },
    {
      id: 'quotes-locate',
      label: 'Quotes match',
      score: 0.3333,
      weight: 2,
      detail: '2/6',
    },
  ],
  artifact: { kind: 'json', content: '[]' },
  judgeInput: {
    rubricId: 'review-matcher@1',
    context: '<document>…</document>',
    answerKey: [{ id: 'duty', quote: 'Responsible for', issue: 'A duty, not an achievement.' }],
    items: [{ id: 'f1', text: 'Quote: "Responsible for…"' }],
  },
  calls: [{ promptTokens: 677, completionTokens: 834, finishReason: 'stop', ms: 5912 }],
  error: null,
  notes: ['6 findings in 1 requests over 1 parts'],
  ms: 5930,
};

describe('bench pack contract', () => {
  it("accepts DocBlocks' manifest and outcome shapes", () => {
    expect(BenchPackManifestSchema.parse(manifest).tasks[0]?.judge?.mode).toBe('matcher');
    expect(BenchCaseOutcomeSchema.parse(outcome).calls[0]?.completionTokens).toBe(834);
  });

  it('rejects a pack from a newer contract, and malformed checks', () => {
    expect(BenchPackManifestSchema.safeParse({ ...manifest, schemaVersion: 3 }).success).toBe(
      false,
    );
    const badCheck = {
      ...outcome,
      checks: [{ id: 'x', label: 'x', score: 1.5, weight: 1 }],
    };
    expect(BenchCaseOutcomeSchema.safeParse(badCheck).success).toBe(false);
  });

  it("accepts meshbench's version-2 manifest and outcome", () => {
    const v2 = {
      ...manifest,
      schemaVersion: 2,
      id: 'meshbench',
      tasks: [
        {
          ...manifest.tasks[0],
          id: 'objects',
          family: 'review',
          judge: {
            rubricId: 'meshbench-visual@1',
            mode: 'visual',
            vision: true,
            instructions: 'Judge the rendered model.',
            axes: [{ id: 'construction', label: 'Construction', description: 'Attached.' }],
          },
          cases: [{ id: 'dining-chair', label: 'A chair', tags: ['grid', 'tier-1'] }],
        },
      ],
      arms: [
        {
          id: 'parts/check',
          label: 'parts with checks',
          format: 'parts',
          feedback: 'check',
          rounds: 3,
        },
      ],
    };
    expect(BenchPackManifestSchema.parse(v2).arms?.[0]?.rounds).toBe(3);
    const drawn = {
      ...outcome,
      schemaVersion: 2,
      taskId: 'objects',
      caseId: 'dining-chair',
      arm: 'parts/check',
      judgeInput: {
        rubricId: 'meshbench-visual@1',
        context: 'A wooden dining chair.',
        checklist: [{ id: 'legs', feature: 'Four legs', importance: 3 }],
        identify: { answer: 'dining chair', choices: ['dining chair', 'stool'] },
        sheetCode: 'K7QXA',
      },
      files: [
        { role: 'sheet', path: 'dining-chair-t0/sheet.png', sha256: 'a'.repeat(64), bytes: 1200 },
      ],
      trace: [
        { round: 0, usable: false, stage: 'compile', message: 'parts[0].size: bad' },
        { round: 1, usable: true, stage: 'built', findings: [], metrics: { parts: 9 } },
      ],
      metrics: { parts: 9, finalRound: 1 },
    };
    expect(BenchCaseOutcomeSchema.parse(drawn).trace?.[1]?.stage).toBe('built');
  });

  it('refuses version-2 fields on a version-1 document, and unsafe file paths', () => {
    expect(BenchCaseOutcomeSchema.safeParse({ ...outcome, arm: 'parts/check' }).success).toBe(
      false,
    );
    expect(BenchPackManifestSchema.safeParse({ ...manifest, arms: [] }).success).toBe(false);
    const escaping = {
      ...outcome,
      schemaVersion: 2,
      files: [{ role: 'glb', path: '../../etc/model.glb', sha256: 'a'.repeat(64), bytes: 1 }],
    };
    expect(BenchCaseOutcomeSchema.safeParse(escaping).success).toBe(false);
    const wrongAnswer = {
      ...outcome,
      schemaVersion: 2,
      judgeInput: {
        rubricId: 'x',
        context: 'y',
        identify: { answer: 'boat', choices: ['car', 'bus'] },
      },
    };
    expect(BenchCaseOutcomeSchema.safeParse(wrongAnswer).success).toBe(false);
  });

  it('reads progress lines and ignores everything else', () => {
    const line = `${BENCH_EVENT_PREFIX}${JSON.stringify({
      type: 'case-done',
      taskId: 'review-resume',
      caseId: 'junior-developer',
      usable: false,
      error: 'infra',
      ms: 12,
      file: '/runs/x.json',
    })}`;
    expect(parseBenchEventLine(line)).toMatchObject({ type: 'case-done', error: 'infra' });
    expect(parseBenchEventLine('Warning: something on stdout')).toBeNull();
    expect(parseBenchEventLine(`${BENCH_EVENT_PREFIX}{not json`)).toBeNull();
    expect(parseBenchEventLine(`${BENCH_EVENT_PREFIX}{"type":"mystery"}`)).toBeNull();
  });
});
