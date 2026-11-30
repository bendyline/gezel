/**
 * Efficiency mode's local pick: a lighter installed model for work marked
 * light (core model-efficiency.ts holds the rules). Full power, the default,
 * runs a gezel set to Default on the person's Default model; only Efficiency
 * moves light work, and only to a model that is loaded already or fits beside
 * what is loaded, so the Default model is never unloaded for it.
 *
 * Floors bound the pick; they never cause one. Routing every step to the
 * cheapest model that cleared its floor sent a solo Builder's game and its
 * repair pass to a 4B beside an idle 26B default (choplifter, 2026-11-28).
 *
 * Pure module: no I/O, no logging. ChatManager assembles the candidates and
 * evidence (`resolveEfficiencyRoute`); everything here is unit-tested with
 * fake inputs.
 *
 * Evidence is ADVISORY, never load-bearing:
 * - A fresh fitness record that says `probed` + not admitted (or a measured
 *   decode rate below the floor) removes a candidate; a missing, stale,
 *   `failed`, `deferred`, or `blocked` record removes nothing.
 * - Gate history DEMOTES (stable-partitions to the back), never excludes.
 */

import {
  LIGHT_MIN_TIER,
  type ModelRoutingSetting,
  type ModelTier,
  resolveModelRouting,
  tierAtLeast,
  tierRank,
} from '@bendyline/gezel';
import type { LocalProviderName } from '@bendyline/gezel-inference/internal/providers/native/engine-key';
import type { ProviderName } from '@bendyline/gezel-inference/internal/providers/types';
import type { ResolvedModelFitness } from '../fitness/manager.js';

export interface RoutingCandidate {
  provider: LocalProviderName;
  modelId: string;
  tier: ModelTier;
  /** Parsed parameter count in billions (from catalog `parameterSize`). */
  parameterSizeB?: number;
  residentBytes?: number;
  /** A replica of this model is resident in the engine pool right now. */
  isResident?: boolean;
  /**
   * Loaded already, or would start beside what is loaded with nothing
   * unloaded. Unknown counts as false.
   */
  fitsBesideLoad?: boolean;
}

export interface ModelFitnessEvidence {
  status: 'probed' | 'failed' | 'deferred' | 'blocked';
  admitted: boolean;
  genTokensPerSec?: number | null;
  stale: boolean;
}

export type FitnessLookup = (provider: string, modelId: string) => ModelFitnessEvidence | undefined;

export interface ModelGateEvidence {
  attempts: number;
  approves: number;
  holds: number;
  pauses: number;
}

export type GateEvidenceLookup = (
  provider: string,
  modelId: string,
) => ModelGateEvidence | undefined;

export interface RoutedModelDecision {
  provider: ProviderName;
  model: string;
  /** The pick's tier; `cloud` for a hosted model. */
  tier?: ModelTier;
  /** Human-readable rationale — logged and stamped on the history event. */
  reason: string;
}

/** Mirrors the fitness probe's throughput floor (checks.ts). */
export const MIN_ROUTING_GEN_TPS = 3;

/** Efficiency mode: `config.modelRouting`, overridden by `GEZEL_MODEL_ROUTING`. */
export function modelRoutingEnabled(
  config: { modelRouting?: ModelRoutingSetting | undefined } = {},
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return resolveModelRouting(config, env) === 'efficiency';
}

/** Adapt C1's resolved fitness records into the ranker's lookup. */
export function fitnessLookupFromRecords(
  records: Array<ResolvedModelFitness & { key?: string }>,
): FitnessLookup {
  const map = new Map<string, ModelFitnessEvidence>();
  for (const r of records) {
    map.set(`${r.record.provider}:${r.record.modelId}`, {
      status: r.record.status,
      admitted: r.record.admitted,
      genTokensPerSec: r.record.genTokensPerSec,
      stale: r.stale,
    });
  }
  return (provider, modelId) => map.get(`${provider}:${modelId}`);
}

/**
 * A candidate is dropped only on FRESH, COMPLETED negative evidence:
 * the proeve ran to a verdict (`probed`), the weights haven't changed
 * since (`!stale`), and either the checks failed or the measured
 * decode rate is under the floor.
 */
function fitnessRejects(evidence: ModelFitnessEvidence | undefined): boolean {
  if (!evidence || evidence.stale || evidence.status !== 'probed') return false;
  if (!evidence.admitted) return true;
  return evidence.genTokensPerSec != null && evidence.genTokensPerSec < MIN_ROUTING_GEN_TPS;
}

/**
 * Demotion, not exclusion: repeated gate pauses (the escalation ladder
 * gave up) or a meaningful attempt count with zero approvals. Raw
 * hold-rate is deliberately NOT a signal — every legitimate repair
 * loop logs holds.
 */
function gateEvidenceDemotes(evidence: ModelGateEvidence | undefined): boolean {
  if (!evidence) return false;
  return evidence.pauses >= 2 || (evidence.attempts >= 6 && evidence.approves === 0);
}

/** The Default model the light pick has to be lighter than. */
export interface PowerModel {
  modelId: string;
  tier: ModelTier;
  parameterSizeB?: number;
}

/** A smaller tier, or the same tier and a known smaller size. */
function lighterThan(c: RoutingCandidate, power: PowerModel): boolean {
  const byTier = tierRank(c.tier) - tierRank(power.tier);
  if (byTier !== 0) return byTier < 0;
  return (
    c.parameterSizeB !== undefined &&
    power.parameterSizeB !== undefined &&
    c.parameterSizeB < power.parameterSizeB
  );
}

/**
 * The lighter installed model for light work, or null to stay on the
 * Default model. Every candidate must clear the work's floor and fit beside
 * what is loaded.
 *
 * - The person's pick (`preferred`), when they made one, is the only
 *   candidate: used when installed, fitting and clearing the floor, else
 *   nothing moves.
 * - Otherwise the pick is lighter than the Default model and never below
 *   {@link LIGHT_MIN_TIER}. A loaded model wins (no load at all), then the
 *   smallest tier that clears, then the smaller model.
 */
export function rankLightModel(args: {
  floor: ModelTier | null;
  power: PowerModel;
  candidates: RoutingCandidate[];
  preferred?: string | undefined;
  fitness?: FitnessLookup;
  gateEvidence?: GateEvidenceLookup;
}): RoutedModelDecision | null {
  const others = args.candidates.filter(
    (c) => c.modelId !== args.power.modelId && c.fitsBesideLoad,
  );
  if (args.preferred) {
    const pick = others.find((c) => c.modelId === args.preferred);
    if (!pick || (args.floor && !tierAtLeast(pick.tier, args.floor))) return null;
    return {
      provider: pick.provider,
      model: pick.modelId,
      tier: pick.tier,
      reason: 'the lighter model chosen in Settings',
    };
  }

  const floor: ModelTier =
    args.floor && tierAtLeast(args.floor, LIGHT_MIN_TIER) ? args.floor : LIGHT_MIN_TIER;
  const eligible = others.filter(
    (c) =>
      tierAtLeast(c.tier, floor) &&
      lighterThan(c, args.power) &&
      !fitnessRejects(args.fitness?.(c.provider, c.modelId)),
  );
  if (eligible.length === 0) return null;

  const kept: RoutingCandidate[] = [];
  const demoted: RoutingCandidate[] = [];
  for (const c of eligible) {
    (gateEvidenceDemotes(args.gateEvidence?.(c.provider, c.modelId)) ? demoted : kept).push(c);
  }
  const byLightest = (a: RoutingCandidate, b: RoutingCandidate): number => {
    if ((a.isResident ? 1 : 0) !== (b.isResident ? 1 : 0)) return a.isResident ? -1 : 1;
    if (tierRank(a.tier) !== tierRank(b.tier)) return tierRank(a.tier) - tierRank(b.tier);
    const aSize = a.parameterSizeB ?? Number.POSITIVE_INFINITY;
    const bSize = b.parameterSizeB ?? Number.POSITIVE_INFINITY;
    if (aSize !== bSize) return aSize - bSize;
    const aBytes = a.residentBytes ?? Number.POSITIVE_INFINITY;
    const bBytes = b.residentBytes ?? Number.POSITIVE_INFINITY;
    if (aBytes !== bBytes) return aBytes - bBytes;
    return a.modelId.localeCompare(b.modelId);
  };
  kept.sort(byLightest);
  demoted.sort(byLightest);
  const pick = kept[0] ?? demoted[0];
  if (!pick) return null;

  const notes = [`lighter than ${args.power.modelId}`, `floor=${floor}`, `tier=${pick.tier}`];
  notes.push(pick.isResident ? 'already loaded' : 'fits beside the Default model');
  if (!kept.includes(pick)) notes.push('demoted-by-gate-history (only candidate)');
  return {
    provider: pick.provider,
    model: pick.modelId,
    tier: pick.tier,
    reason: notes.join('; '),
  };
}
