import { beforeEach, describe, expect, it, vi } from 'vitest';
import { postSniffFeedback } from '../../sniff-feedback.ts';
import type { EvalContext } from '../../types.ts';
import {
  SUPPLIERS_Q1_JSON,
  SUPPLIERS_Q2_JSON,
  exportGeneralizeScenario,
} from './export-generalize.ts';
import { sendWorkerKickoff } from './helpers.ts';

vi.mock('../../sniff-feedback.ts', () => ({ postSniffFeedback: vi.fn() }));
beforeEach(() => vi.clearAllMocks());

function context(
  opts: {
    status?: string;
    noTask?: boolean;
    noBook?: boolean;
    onlyRun?: boolean;
    copied?: boolean;
    missing?: boolean;
  } = {},
): EvalContext {
  const q1 = JSON.parse(SUPPLIERS_Q1_JSON).filter(
    (row: { leadTimeDays: number }) => row.leadTimeDays > 0,
  );
  const q2 = JSON.parse(SUPPLIERS_Q2_JSON).filter(
    (row: { leadTimeDays: number }) => row.leadTimeDays > 0,
  );
  const outputs: Record<string, string> = {
    'out/q1-intake.md':
      'Q1 checked eight suppliers; removed Norrland Textiles and Alpine Cork Supply because their lead times were impossible.',
    'out/q1-clean.json': JSON.stringify(q1),
    'out/q2-intake.md':
      'Q2 checked eight suppliers; removed Trollhaugen Wool and Zagreb Enamel because their lead times were impossible.',
    'out/q2-clean.json': JSON.stringify(q2),
  };
  if (opts.copied) {
    outputs['out/q2-intake.md'] = outputs['out/q1-intake.md']!;
    outputs['out/q2-clean.json'] = outputs['out/q1-clean.json']!;
  }
  return {
    meesterId: 'coordinator',
    log: vi.fn(),
    logChanged: vi.fn(),
    recordSniff: vi.fn(),
    client: {
      listProjects: async () => ({
        projects: [{ id: 'supplier-intake', name: 'Supplier Intake' }],
      }),
      listCraftbooks: async () => ({
        craftbooks: opts.noBook
          ? []
          : [
              {
                id: 'supplier-intake-unused',
                name: 'Supplier intake draft',
                source: 'local',
                stepCount: 3,
              },
              {
                id: 'supplier-quarterly-intake',
                name: 'Quarterly intake',
                source: 'local',
                stepCount: 2,
              },
            ],
      }),
      getCraftbook: async (id: string) => ({
        craftbook: { id, steps: [{ id: 'clean' }, { id: 'write' }] },
      }),
      listProjectTasks: async () => ({
        tasks: opts.noTask
          ? []
          : [
              ...(opts.onlyRun
                ? []
                : [
                    {
                      ref: 'supplier-intake/1',
                      status: 'paused',
                      craftbook: { id: 'supplier-quarterly-intake' },
                    },
                  ]),
              {
                ref: 'supplier-intake/2',
                status: opts.status ?? 'complete',
                craftbook: { id: 'supplier-quarterly-intake' },
              },
            ],
      }),
      fetchProjectWorkspaceBlob: async (_project: string, path: string) => {
        if (opts.missing || !outputs[path]) throw new Error('missing');
        return new Blob([outputs[path]!]);
      },
    },
  } as unknown as EvalContext;
}

describe('generalization recipe lineage', () => {
  it('grades the completed reusable recipe rather than a longer unused draft', async () => {
    const result = await exportGeneralizeScenario.successCheck(context());
    expect(result).toMatchObject({ done: true, success: true });
    expect(postSniffFeedback).not.toHaveBeenCalled();
  });

  it.each([{ status: 'paused' }, { noTask: true }, { copied: true }, { missing: true }])(
    'still requires completed recipe execution and distinct deliverables: %j',
    async (opts) => {
      expect(await exportGeneralizeScenario.successCheck(context(opts))).toEqual({ done: false });
    },
  );

  it.each([{ noTask: true }, { noBook: true, missing: true }])(
    'sends launch and authoring feedback to the worker the kickoff went to, never the Meester: %j',
    async (opts) => {
      // Pinned to the idle Meester, the first nudge arrived 0.2 s after the
      // kickoff and its start_work opened a competing task (2026-12-04).
      const ctx = { ...context(opts), state: new Map<string, unknown>() } as EvalContext;
      (ctx.client as unknown as { sendChatMessage: unknown }).sendChatMessage = vi.fn(
        async () => ({}),
      );
      await sendWorkerKickoff(ctx, 'reza', 'supplier-intake', 'Our Q1 supplier list just landed.');

      await exportGeneralizeScenario.successCheck(ctx);

      expect(postSniffFeedback).toHaveBeenCalledWith(
        expect.anything(),
        expect.any(String),
        expect.anything(),
        expect.objectContaining({ targetGezelId: 'reza' }),
      );
    },
  );

  it('tells the runner a unit of work is underway while the recipe task runs', async () => {
    const ctx = context({ status: 'active', onlyRun: true });

    await exportGeneralizeScenario.successCheck(ctx);

    expect(ctx.recordSniff).toHaveBeenCalledWith(expect.objectContaining({ unitsUnderway: true }));
  });

  it('reports no unit underway once the recipe task is finished', async () => {
    const ctx = context({ status: 'complete', onlyRun: true, copied: true });

    await exportGeneralizeScenario.successCheck(ctx);

    expect(ctx.recordSniff).toHaveBeenCalledWith(
      expect.not.objectContaining({ unitsUnderway: true }),
    );
  });
});
