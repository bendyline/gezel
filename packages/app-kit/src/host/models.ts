/**
 * Translate a Gezel model listing into the port's model types.
 *
 * Gezel's `/v1/models` lists two kinds of entry: the person's gezels
 * (`owned_by: 'gezel'`), led by the one Gezel falls back to for an unknown
 * model, and raw provider models as `<provider>:<model>`. Both are offered;
 * the fallback gezel is the default because it is the choice the person
 * already made in Gezel for connected apps. Downloadable entries are listed
 * separately, best match for this device first.
 *
 * Ported from DocBlocks' `ai-models.ts` and `ai-provider-models.ts`. What was
 * DocBlocks policy there (rank by docbench, never recommend one model family,
 * a docbench score for Apple's model) is {@link ModelPolicy} here.
 */

import type {
  AiModelDocbench,
  AiModelDownloadInfo,
  AiModelFit,
  AiModelInfo,
  AiModelToolTurns,
} from '../port/types.js';
import { AI_WIRE_LIMITS, isBoundedString, parseAiModelDocbench } from '../port/wire.js';

/**
 * The fields read from one listing entry. An SDK `ModelDescriptor` is one;
 * fields an older Gezel does not send stay unknown until read.
 */
export interface KitModelEntry {
  readonly id: string;
  readonly owned_by?: string | undefined;
  readonly context_window?: number | undefined;
  /** The most a reply may ask for. A phone refuses a request above it. */
  readonly max_output_tokens?: number | undefined;
  /** The request options the model accepts, when the provider says. A phone refuses others. */
  readonly supported_options?: readonly string[] | undefined;
  readonly name?: string | undefined;
  readonly role?: string | undefined;
  readonly is_fallback?: boolean | undefined;
  readonly availability?:
    | 'available'
    | 'unavailable'
    | 'download-required'
    | 'downloading'
    | undefined;
  readonly unavailable_reason?: string | undefined;
  readonly locality?: 'on-device' | 'network' | 'unknown' | undefined;
  /** How the model becomes ready; a system value marks an OS model such as Apple's. */
  readonly preparation?: string | undefined;
  readonly download_bytes?: number | undefined;
  readonly fit?: unknown;
  readonly recommendation?: unknown;
  readonly tool_loop?: unknown;
  readonly launch_context_window?: unknown;
  readonly docbench?: unknown;
  readonly docbench_recommendation?: unknown;
  /** What {@link toAiLibrary} reads besides. See Gezel's `AppModelSchema`. */
  readonly source?: unknown;
  readonly runs_on?: unknown;
  readonly company?: unknown;
  readonly engine?: unknown;
  readonly group?: unknown;
  readonly builds?: unknown;
  readonly size_bytes?: unknown;
  readonly quantization?: unknown;
  readonly license?: unknown;
  readonly license_url?: unknown;
  readonly maker?: unknown;
  readonly removable?: unknown;
  readonly shared?: unknown;
  readonly download?: unknown;
}

/** An app's own rules for which models it recommends. */
export interface ModelPolicy {
  /**
   * Which of Gezel's ratings orders the downloadable models. `docbench` ranks
   * by measured quality on document work when Gezel sends it, falling back to
   * the general rating; `general` (the default) uses Gezel's curated rating.
   */
  readonly ranking?: 'general' | 'docbench';
  /** Models never offered as the one recommendation, whatever the rating says. */
  readonly neverRecommend?: (model: { readonly id: string; readonly label: string }) => boolean;
  /** A docbench result for a model Gezel does not rate, such as an operating-system model. */
  readonly docbenchFor?: (id: string) => AiModelDocbench | undefined;
}

const RUNNABLE_FIT_TIERS: ReadonlySet<unknown> = new Set(['fits', 'fits-offload', 'tight']);

export function boundText(text: string, limit: number): string {
  const clean = text.replaceAll('\0', '').trim();
  return clean.length <= limit ? clean : `${clean.slice(0, limit - 1)}…`;
}

function boundLabel(label: string): string {
  return boundText(label, AI_WIRE_LIMITS.labelCharacters);
}

export function tokenWindow(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= AI_WIRE_LIMITS.contextWindowCeiling
    ? value
    : null;
}

/** `too-big` when this machine cannot hold the model; null when nothing readable was sent. */
function fitOf(entry: KitModelEntry): AiModelFit | 'too-big' | null {
  const fit = entry.fit;
  if (typeof fit !== 'object' || fit === null) return null;
  const { tier, label, detail } = fit as Record<string, unknown>;
  if (tier === 'too-big') return 'too-big';
  if (!RUNNABLE_FIT_TIERS.has(tier) || typeof label !== 'string' || typeof detail !== 'string') {
    return null;
  }
  const shortLabel = boundLabel(label);
  if (!shortLabel) return null;
  return {
    tier: tier as AiModelFit['tier'],
    label: shortLabel,
    detail: boundText(detail, AI_WIRE_LIMITS.messageCharacters),
  };
}

function readDocbench(value: unknown): AiModelDocbench | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { score, band, version, families } = value as Record<string, unknown>;
  return (
    parseAiModelDocbench({
      score,
      band,
      version,
      families: families === undefined ? {} : families,
    }) ?? undefined
  );
}

export function docbenchOf(
  entry: KitModelEntry,
  policy: ModelPolicy,
): { docbench?: AiModelDocbench } {
  const docbench = readDocbench(entry.docbench) ?? policy.docbenchFor?.(entry.id);
  return docbench ? { docbench } : {};
}

function readRanking(value: unknown): { score: number | null; recommended: boolean } | null {
  if (typeof value !== 'object' || value === null) return null;
  const { score, recommended } = value as Record<string, unknown>;
  return {
    score:
      typeof score === 'number' && Number.isInteger(score) && score >= 0 && score <= 100
        ? score
        : null,
    recommended: recommended === true,
  };
}

export function rankingOf(
  entry: KitModelEntry,
  policy: ModelPolicy,
): { score: number | null; recommended: boolean } {
  const docbench =
    policy.ranking === 'docbench' ? readRanking(entry.docbench_recommendation) : null;
  return docbench ?? readRanking(entry.recommendation) ?? { score: null, recommended: false };
}

/** The operating system supplies this model (Apple Foundation Models), not a download. */
export function isSystemModel(entry: KitModelEntry): boolean {
  return entry.preparation === 'system-download' || entry.preparation === 'system-settings';
}

export function toolTurnsOf(entry: KitModelEntry): { toolTurns?: AiModelToolTurns } {
  const value = entry.tool_loop;
  if (typeof value !== 'object' || value === null) return {};
  const {
    supported,
    transcript,
    max_tools: maxTools,
    reliability,
  } = value as Record<string, unknown>;
  if (typeof supported !== 'boolean') return {};
  return {
    toolTurns: {
      supported,
      maxTools:
        typeof maxTools === 'number' && Number.isInteger(maxTools) && maxTools >= 0
          ? Math.min(maxTools, AI_WIRE_LIMITS.maxTools)
          : 0,
      transcript: transcript === 'text' ? 'text' : 'wire',
      reliability:
        reliability === 'verified' || reliability === 'failed' ? reliability : 'unverified',
    },
  };
}

function providerOf(entry: KitModelEntry): string | null {
  if (entry.owned_by === 'gezel') return null;
  const separator = entry.id.indexOf(':');
  return separator > 0 ? entry.id.slice(0, separator) : (entry.owned_by ?? null);
}

export function labelFor(entry: KitModelEntry): string {
  if (entry.owned_by === 'gezel') {
    const name = entry.name?.trim();
    if (!name) return entry.id;
    const role = entry.role?.trim();
    return role && role.toLowerCase() !== name.toLowerCase() ? `${name} (${role})` : name;
  }
  const name = entry.name?.trim();
  if (name && name !== entry.id) return name;
  const provider = providerOf(entry);
  const model = provider ? entry.id.slice(provider.length + 1) : entry.id;
  return provider && model ? `${model} · ${provider}` : entry.id;
}

/**
 * Every entry that is installed or may become ready, in provider order,
 * deduplicated and capped. Exactly one entry is the default when any is
 * ready: the provider's fallback, or the first ready entry.
 */
export function toAiModelList(
  entries: readonly KitModelEntry[],
  options: {
    /** False when this connection cannot run tool turns, whatever the listing says. */
    readonly toolTurns?: boolean;
    readonly policy?: ModelPolicy;
  } = {},
): AiModelInfo[] {
  const policy = options.policy ?? {};
  const seen = new Set<string>();
  const accepted: Array<{ entry: KitModelEntry; label: string }> = [];
  for (const entry of entries) {
    if (accepted.length >= AI_WIRE_LIMITS.modelEntries) break;
    if (entry.availability === 'download-required' || entry.availability === 'downloading') {
      continue;
    }
    if (!isBoundedString(entry.id, AI_WIRE_LIMITS.identifierCharacters, 1)) continue;
    if (seen.has(entry.id)) continue;
    const label = boundLabel(labelFor(entry));
    if (!label) continue;
    seen.add(entry.id);
    accepted.push({ entry, label });
  }

  const fallbackIndex = accepted.findIndex(
    ({ entry }) => entry.is_fallback === true && entry.availability !== 'unavailable',
  );
  const firstReady = accepted.findIndex(({ entry }) => entry.availability !== 'unavailable');
  const defaultIndex = fallbackIndex >= 0 ? fallbackIndex : firstReady;
  return accepted.map(({ entry, label }, index) => {
    const launch = tokenWindow(entry.launch_context_window);
    return {
      id: entry.id,
      label,
      // Locality is a reported capability, never a guess from a provider name.
      local:
        entry.runs_on === undefined
          ? entry.locality === 'on-device'
          : entry.runs_on === 'this-computer',
      contextWindow: tokenWindow(entry.context_window),
      isDefault: index === defaultIndex,
      ...docbenchOf(entry, policy),
      ...(isSystemModel(entry) ? { system: true } : {}),
      ...(options.toolTurns === false ? {} : toolTurnsOf(entry)),
      ...(launch === null ? {} : { launchContextWindow: launch }),
      ...(entry.availability === 'unavailable'
        ? {
            availability: 'unavailable' as const,
            ...(entry.unavailable_reason
              ? {
                  unavailableReason: boundText(
                    entry.unavailable_reason,
                    AI_WIRE_LIMITS.messageCharacters,
                  ),
                }
              : {}),
          }
        : {}),
    };
  });
}

/**
 * Unrate models the app never recommends. When one of them was the provider's
 * recommendation, the best-scored remaining model takes its place and the
 * other scores are rescaled against it, as the provider rates them.
 */
export function withoutNeverRecommended<
  M extends Pick<AiModelDownloadInfo, 'id' | 'label' | 'recommended' | 'score'>,
>(models: M[], policy: ModelPolicy): M[] {
  const never = policy.neverRecommend;
  if (!never || !models.some((model) => never(model))) return models;
  const lostRecommendation = models.some((model) => model.recommended && never(model));
  const kept = models.map((model) =>
    never(model) ? { ...model, recommended: false, score: null } : model,
  );
  if (!lostRecommendation || kept.some((model) => model.recommended)) return kept;
  const best = kept.reduce<M | null>(
    (top, model) => (model.score !== null && model.score > (top?.score ?? 0) ? model : top),
    null,
  );
  const bestScore = best?.score;
  if (!best || !bestScore) return kept;
  return kept.map((model) =>
    model === best
      ? { ...model, recommended: true, score: 100 }
      : model.score === null
        ? model
        : { ...model, score: Math.min(99, Math.round((100 * model.score) / bestScore)) },
  );
}

/**
 * The downloadable part of a listing that can run on this device, best match
 * first: the recommendation, then by score, unrated entries in provider
 * order. A model the provider rates too big for this machine is dropped:
 * offering it would be a download that never loads.
 */
export function toAiModelDownloadList(
  entries: readonly KitModelEntry[],
  options: { readonly policy?: ModelPolicy } = {},
): AiModelDownloadInfo[] {
  const policy = options.policy ?? {};
  const seen = new Set<string>();
  const models: AiModelDownloadInfo[] = [];
  for (const entry of entries) {
    if (models.length >= AI_WIRE_LIMITS.modelEntries) break;
    if (entry.availability !== 'download-required' && entry.availability !== 'downloading') {
      continue;
    }
    if (!isBoundedString(entry.id, AI_WIRE_LIMITS.identifierCharacters, 1)) continue;
    if (seen.has(entry.id)) continue;
    const fit = fitOf(entry);
    if (fit === 'too-big') continue;
    const label = boundLabel(labelFor(entry));
    if (!label) continue;
    const bytes = entry.download_bytes;
    seen.add(entry.id);
    models.push({
      id: entry.id,
      label,
      contextWindow: tokenWindow(entry.context_window),
      downloadBytes:
        typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null,
      state: entry.availability,
      fit,
      ...rankingOf(entry, policy),
      ...docbenchOf(entry, policy),
    });
  }
  return withoutNeverRecommended(models, policy).sort(
    (a, b) => Number(b.recommended) - Number(a.recommended) || (b.score ?? -1) - (a.score ?? -1),
  );
}
