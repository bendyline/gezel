import { describe, expect, it } from 'vitest';
import type { ResolvedModelFitness } from '../fitness/manager.js';
import {
  type ModelFitnessEvidence,
  type ModelGateEvidence,
  type PowerModel,
  type RoutingCandidate,
  fitnessLookupFromRecords,
  modelRoutingEnabled,
  rankLightModel,
} from './model-routing.js';

function candidate(overrides: Partial<RoutingCandidate> & { modelId: string }): RoutingCandidate {
  return {
    provider: 'llama-cpp',
    tier: 'small',
    fitsBesideLoad: true,
    ...overrides,
  };
}

/** The dev-host fleet shape: the 27b Default plus e2b, e4b and a 20b. */
const POWER: PowerModel = { modelId: 'qwen3.6-27b-q4', tier: 'medium', parameterSizeB: 27 };
const FLEET: RoutingCandidate[] = [
  candidate({ modelId: 'gemma4-e2b-q4', tier: 'tiny', parameterSizeB: 2.3 }),
  candidate({ modelId: 'gemma4-e4b-q4', tier: 'small', parameterSizeB: 8 }),
  candidate({ modelId: 'gpt-oss-20b-q4', tier: 'medium', parameterSizeB: 20 }),
  candidate({ modelId: 'qwen3.6-27b-q4', tier: 'medium', parameterSizeB: 27, isResident: true }),
];

describe('rankLightModel', () => {
  it('moves light work to the smallest model at or above small, never the Default', () => {
    const pick = rankLightModel({ floor: null, power: POWER, candidates: FLEET });
    expect(pick?.model).toBe('gemma4-e4b-q4');
    expect(pick?.tier).toBe('small');
    expect(pick?.reason).toContain('lighter than qwen3.6-27b-q4');
  });

  it('never picks a tiny model on its own, whatever the floor says', () => {
    const pick = rankLightModel({ floor: 'tiny', power: POWER, candidates: FLEET });
    expect(pick?.model).toBe('gemma4-e4b-q4');
  });

  it('honors a floor above small, and stays on the Default when only it clears', () => {
    expect(rankLightModel({ floor: 'medium', power: POWER, candidates: FLEET })?.model).toBe(
      'gpt-oss-20b-q4',
    );
    expect(rankLightModel({ floor: 'large', power: POWER, candidates: FLEET })).toBeNull();
  });

  it('never moves up or sideways: nothing lighter than the Default means no move', () => {
    const small: PowerModel = { modelId: 'gemma4-e4b-q4', tier: 'small', parameterSizeB: 8 };
    expect(rankLightModel({ floor: null, power: small, candidates: FLEET })).toBeNull();
  });

  it('never loads a model that does not fit beside the Default one', () => {
    const pick = rankLightModel({
      floor: null,
      power: POWER,
      candidates: FLEET.map((c) =>
        c.modelId === 'gemma4-e4b-q4' ? { ...c, fitsBesideLoad: false } : c,
      ),
    });
    expect(pick?.model).toBe('gpt-oss-20b-q4');
    expect(
      rankLightModel({
        floor: null,
        power: POWER,
        candidates: FLEET.map((c) => ({ ...c, fitsBesideLoad: false })),
      }),
    ).toBeNull();
  });

  it('prefers a model that is already loaded over a smaller one it would have to load', () => {
    const pick = rankLightModel({
      floor: null,
      power: POWER,
      candidates: [
        candidate({ modelId: 'gemma4-e4b-q4', tier: 'small', parameterSizeB: 8 }),
        candidate({ modelId: 'qwen3.5-9b-q4', tier: 'small', parameterSizeB: 9, isResident: true }),
      ],
    });
    expect(pick?.model).toBe('qwen3.5-9b-q4');
    expect(pick?.reason).toContain('already loaded');
  });

  it("uses the person's pick as the only candidate", () => {
    expect(
      rankLightModel({ floor: null, power: POWER, candidates: FLEET, preferred: 'gemma4-e2b-q4' })
        ?.model,
    ).toBe('gemma4-e2b-q4');
    expect(
      rankLightModel({
        floor: 'small',
        power: POWER,
        candidates: FLEET,
        preferred: 'gemma4-e2b-q4',
      }),
    ).toBeNull();
    expect(
      rankLightModel({
        floor: null,
        power: POWER,
        candidates: FLEET.map((c) => ({ ...c, fitsBesideLoad: false })),
        preferred: 'gemma4-e4b-q4',
      }),
    ).toBeNull();
    expect(
      rankLightModel({ floor: null, power: POWER, candidates: FLEET, preferred: 'not-installed' }),
    ).toBeNull();
  });

  it('a smaller model of the same tier counts as lighter only when both sizes are known', () => {
    const power: PowerModel = { modelId: 'big-30b', tier: 'medium', parameterSizeB: 30 };
    expect(
      rankLightModel({
        floor: 'medium',
        power,
        candidates: [candidate({ modelId: 'mid-20b', tier: 'medium', parameterSizeB: 20 })],
      })?.model,
    ).toBe('mid-20b');
    expect(
      rankLightModel({
        floor: 'medium',
        power,
        candidates: [candidate({ modelId: 'mystery', tier: 'medium' })],
      }),
    ).toBeNull();
  });

  describe('fitness filter (advisory)', () => {
    const fitness =
      (map: Record<string, ModelFitnessEvidence>) => (provider: string, modelId: string) =>
        map[`${provider}:${modelId}`];

    it('fresh probed-and-rejected records exclude a candidate', () => {
      const pick = rankLightModel({
        floor: null,
        power: POWER,
        candidates: FLEET,
        fitness: fitness({
          'llama-cpp:gemma4-e4b-q4': { status: 'probed', admitted: false, stale: false },
        }),
      });
      expect(pick?.model).toBe('gpt-oss-20b-q4');
    });

    it('a measured decode rate below the floor excludes a candidate', () => {
      const pick = rankLightModel({
        floor: null,
        power: POWER,
        candidates: FLEET,
        fitness: fitness({
          'llama-cpp:gemma4-e4b-q4': {
            status: 'probed',
            admitted: true,
            genTokensPerSec: 1.2,
            stale: false,
          },
        }),
      });
      expect(pick?.model).toBe('gpt-oss-20b-q4');
    });

    it('failed, deferred, stale, and missing records never exclude', () => {
      for (const evidence of [
        { status: 'failed' as const, admitted: false, stale: false },
        { status: 'deferred' as const, admitted: false, stale: false },
        { status: 'probed' as const, admitted: false, stale: true },
        undefined,
      ]) {
        const pick = rankLightModel({
          floor: null,
          power: POWER,
          candidates: FLEET,
          fitness: () => evidence,
        });
        expect(pick?.model).toBe('gemma4-e4b-q4');
      }
    });
  });

  describe('gate-evidence demotion (never exclusion)', () => {
    const evidence =
      (map: Record<string, ModelGateEvidence>) => (provider: string, modelId: string) =>
        map[`${provider}:${modelId}`];
    const pair = [
      candidate({ modelId: 'worker-8b', tier: 'small', parameterSizeB: 8 }),
      candidate({ modelId: 'steady-9b', tier: 'small', parameterSizeB: 9 }),
    ];

    it('repeated pauses demote a candidate behind its peers', () => {
      const pick = rankLightModel({
        floor: null,
        power: POWER,
        candidates: pair,
        gateEvidence: evidence({
          'llama-cpp:worker-8b': { attempts: 10, approves: 3, holds: 7, pauses: 2 },
        }),
      });
      expect(pick?.model).toBe('steady-9b');
    });

    it('many attempts with zero approvals demote', () => {
      const pick = rankLightModel({
        floor: null,
        power: POWER,
        candidates: pair,
        gateEvidence: evidence({
          'llama-cpp:worker-8b': { attempts: 6, approves: 0, holds: 6, pauses: 0 },
        }),
      });
      expect(pick?.model).toBe('steady-9b');
    });

    it('normal repair-loop holds and small samples do NOT demote', () => {
      for (const record of [
        { attempts: 10, approves: 5, holds: 5, pauses: 1 },
        { attempts: 3, approves: 0, holds: 3, pauses: 0 },
      ]) {
        const pick = rankLightModel({
          floor: null,
          power: POWER,
          candidates: pair,
          gateEvidence: evidence({ 'llama-cpp:worker-8b': record }),
        });
        expect(pick?.model).toBe('worker-8b');
      }
    });

    it('the only candidate is still picked even when demoted', () => {
      const pick = rankLightModel({
        floor: null,
        power: POWER,
        candidates: [candidate({ modelId: 'only-8b', tier: 'small', parameterSizeB: 8 })],
        gateEvidence: evidence({
          'llama-cpp:only-8b': { attempts: 12, approves: 0, holds: 12, pauses: 3 },
        }),
      });
      expect(pick?.model).toBe('only-8b');
      expect(pick?.reason).toContain('demoted-by-gate-history');
    });
  });
});

describe('fitnessLookupFromRecords', () => {
  it('maps resolved records into evidence keyed by provider:model', () => {
    const ok = { ok: true, detail: 'fine' };
    const record: ResolvedModelFitness = {
      record: {
        schemaVersion: 1,
        provider: 'llama-cpp',
        modelId: 'gemma4-e4b-q4',
        status: 'probed',
        admitted: true,
        genTokensPerSec: 24,
        createdAt: 'T',
        durationMs: 1,
        trigger: 'manual',
        host: { totalRamBytes: 1, gpuVramBytes: null, source: 't' },
        checks: {
          spawn: ok,
          toolRoundTrip: ok,
          throughput: ok,
          reasoningBudget: ok,
          contextFit: ok,
        },
      },
      stale: false,
      hardwareChanged: false,
    };
    const lookup = fitnessLookupFromRecords([record]);
    expect(lookup('llama-cpp', 'gemma4-e4b-q4')).toEqual({
      status: 'probed',
      admitted: true,
      genTokensPerSec: 24,
      stale: false,
    });
    expect(lookup('llama-cpp', 'unknown')).toBeUndefined();
  });
});

describe('modelRoutingEnabled', () => {
  it('follows config.modelRouting, with GEZEL_MODEL_ROUTING overriding both ways', () => {
    expect(modelRoutingEnabled({}, {})).toBe(false);
    expect(modelRoutingEnabled({ modelRouting: 'efficiency' }, {})).toBe(true);
    expect(modelRoutingEnabled({}, { GEZEL_MODEL_ROUTING: 'efficiency' })).toBe(true);
    expect(
      modelRoutingEnabled({ modelRouting: 'efficiency' }, { GEZEL_MODEL_ROUTING: 'off' }),
    ).toBe(false);
    expect(modelRoutingEnabled({}, { GEZEL_MODEL_ROUTING: '1' })).toBe(false);
    expect(modelRoutingEnabled({}, { GEZEL_DISABLE_MODEL_ROUTING: '0' })).toBe(false);
  });
});
