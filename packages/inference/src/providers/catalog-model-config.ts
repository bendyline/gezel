import {
  type ChatModelManifest,
  catalogReasoningBudget,
  findSettingsDonorByName,
  normalizeChatModelCatalogId,
} from '@bendyline/gezel';
import type { CatalogService } from '@bendyline/gezel-catalog';

/**
 * Translate a possibly-tag-shaped model id to its canonical catalog
 * id. The chat manager stores `record.model` as whatever string the
 * caller passed — which is often the Ollama tag (`gemma4:26b`,
 * `qwen3.6:latest`) rather than the catalog id (`gemma4-26b`,
 * `qwen3.6`). All downstream lookups (parameter size, profile
 * resolution) need the catalog id; without this translation they
 * miss and fall through to tier defaults, which silently disables
 * every per-model behavior the manifest declared.
 *
 * Resolution order:
 *   1. Direct id lookup — `catalog.get('chat-model', modelId)` hits
 *      when the caller passed the canonical id (e.g. `gemma4-26b`).
 *   2. Tag-aware fallback — list every chat-model entry and find
 *      one whose `ollama.tag` matches the requested string (or its
 *      `:latest`-stripped form). Worth the O(n) walk because the
 *      catalog list is small (~12 entries) and the result of step 1
 *      determines whether the per-model behaviors fire at all.
 *
 * Returns `undefined` when neither path resolves — caller falls back
 * to the original modelId string for downstream logic. Best-effort:
 * any thrown error from the catalog returns undefined silently.
 */
export async function resolveCatalogIdFromModelId(
  catalog: CatalogService,
  modelId: string | undefined,
): Promise<string | undefined> {
  if (!modelId) return undefined;
  const normalized = normalizeChatModelCatalogId(modelId);
  try {
    const direct = await catalog.get('chat-model', normalized ?? modelId);
    if (direct && direct.manifest.kind === 'chat-model') return direct.manifest.id;
  } catch {
    // Fall through to the tag-aware path.
  }
  try {
    const baseTag = modelId.replace(/:latest$/, '');
    const items = await catalog.list('chat-model');
    for (const item of items) {
      if (item.manifest.kind !== 'chat-model') continue;
      const tag = item.manifest.ollama?.tag;
      if (tag === modelId || tag === baseTag) return item.manifest.id;
    }
  } catch {
    // Fall through.
  }
  // A model server's id carries its server and often a namespace before the
  // model's own name (`ghost/ghost-local/qwen3.8:27b`); the name is last.
  const slash = modelId.lastIndexOf('/');
  if (slash > 0 && slash < modelId.length - 1) {
    return resolveCatalogIdFromModelId(catalog, modelId.slice(slash + 1));
  }
  return undefined;
}

export interface SettingsCatalogEntry {
  catalogId: string;
  /** Matched by model name rather than by the catalog's own id or tag. */
  byName: boolean;
}

/**
 * The catalog entry whose settings (sampling, reply cap, reasoning, prompt
 * behaviors) a session's model runs with. The catalog's own id or tag first.
 * A model on a model server is often named the way its publisher or the
 * server names it (`Qwen/Qwen4-35B-A3B-FP8`, `qwen4-35b-a3b:q4_k_m`), and
 * without this it ran with no settings at all: no sampling, no reply cap, no
 * thinking setup. So for that provider only, an entry for the same model by
 * name lends its settings (`findSettingsDonorByName`). Never used for engine
 * launch settings, which describe the catalog's own files.
 */
export async function resolveSettingsCatalogEntry(
  catalog: CatalogService,
  providerName: string,
  modelId: string | undefined,
): Promise<SettingsCatalogEntry | undefined> {
  const exact = await resolveCatalogIdFromModelId(catalog, modelId);
  if (exact) return { catalogId: exact, byName: false };
  if (!modelId || providerName !== 'openai-compatible') return undefined;
  try {
    const items = await catalog.list('chat-model');
    const curated = items
      .filter((item) => item.sourceId !== 'imported' && item.manifest.kind === 'chat-model')
      .map((item) => item.manifest as ChatModelManifest);
    const donor = findSettingsDonorByName(curated, modelId);
    return donor ? { catalogId: donor.id, byName: true } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Catalog-driven `--reasoning-budget N` lookup. Returns the integer
 * the supervisor passes to `llama-server`, or undefined to leave the
 * default unrestricted (-1). The rule itself is shared with the phone's
 * native chat layer: see `catalogReasoningBudget`.
 */
export async function resolveCatalogReasoningBudget(
  catalog: CatalogService,
  catalogId: string | undefined,
): Promise<number | undefined> {
  if (!catalogId) return undefined;
  try {
    const resolvedCatalogId = (await resolveCatalogIdFromModelId(catalog, catalogId)) ?? catalogId;
    const detail = await catalog.get('chat-model', resolvedCatalogId);
    if (!detail || detail.manifest.kind !== 'chat-model') return undefined;
    return catalogReasoningBudget(detail.manifest.tuning);
  } catch {
    return undefined;
  }
}

/**
 * The catalog manifest's per-model llama.cpp engine-launch defaults
 * (`tuning.engine.llamaCpp`), if any. Mirrors
 * {@link resolveCatalogReasoningBudget}: engine flags are a model-LOAD
 * concern (argv), so we read them straight off the manifest rather than
 * the per-request tuning resolver. Returns undefined on any miss — the
 * launcher then falls through to global `config.llamaCpp*` + server
 * defaults.
 */
export async function resolveCatalogLlamaCppEngineConfig(
  catalog: CatalogService,
  catalogId: string | undefined,
) {
  if (!catalogId) return undefined;
  try {
    const resolvedCatalogId = (await resolveCatalogIdFromModelId(catalog, catalogId)) ?? catalogId;
    const detail = await catalog.get('chat-model', resolvedCatalogId);
    if (!detail || detail.manifest.kind !== 'chat-model') return undefined;
    return detail.manifest.tuning?.engine?.llamaCpp;
  } catch {
    return undefined;
  }
}
