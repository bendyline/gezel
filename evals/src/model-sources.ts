/**
 * Which install sources a catalog chat-model ships, and a guard that stops
 * a trial before warm when the chosen local engine can't run the model.
 *
 * A manifest can be perfectly valid yet carry only some engine sources —
 * `nemotron3-super-120b-q4`, for instance, is GGUF-only (no MLX quant
 * exists upstream). Combined with the Apple-Silicon `defaultProvider()` = MLX
 * default, a bare `pnpm eval:run … --model nemotron3-…` on a Mac would
 * otherwise pick MLX, find no MLX weights, and fail deep in warm with an
 * opaque error several seconds (or a download) later. This guard turns that
 * into an instant, actionable message naming the engine to use instead.
 *
 * Source presence is read from the catalog's resolved `index.json` — the
 * same merged (identity + version) view the runtime resolves against — so it
 * never disagrees with what would actually be installed. Reading raw
 * per-model `manifest.json` files would be subtler: source blocks live in the
 * version payload; any copy left in an identity is legacy authoring metadata,
 * not the runtime contract.
 */
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ds4SsdStreamingSupported, normalizeChatModelCatalogId } from '@bendyline/gezel';
import { gildeDataDir } from '@bendyline/gezel-catalog';
import { type ChatProvider, isLocalEngine } from './providers.ts';

export interface ChatModelSources {
  ollama: boolean;
  llamaCpp: boolean;
  mlx: boolean;
  ds4: boolean;
}

/**
 * What the catalog says a *currently correct* install of this model looks
 * like, per engine. Compared against the `manifest.json` an install writes
 * so the warm cache can tell "already present" apart from "already present
 * but built from weights the catalog has since moved off".
 *
 * `catalogVersion` is the coarse signal (always present); `sha256` /
 * `huggingfaceRepo` are the precise ones and catch the case where a version
 * bump repoints at different upstream weights (a repo move, a requant).
 * `draftFilename` is separate because MTP/speculative-decoding sidecars were
 * added to existing models — an install predating them is complete by the
 * old contract yet misses the draft weights the engine now expects.
 */
export interface ChatModelInstallIdentity {
  catalogVersion?: string;
  sha256?: string;
  fileSha256?: Record<string, string>;
  huggingfaceRepo?: string;
  weightsFilename?: string;
  draftFilename?: string;
  /** The llama-server backends that fetch that drafter, when it is limited to some. */
  draftBackends?: string[];
  visionEncoderFilename?: string;
}

interface EngineBlock {
  files?: Array<{ name: string; sha256?: string }>;
  /** A sharded llama.cpp GGUF, by repo-relative path (`UD-IQ4_XS/…-00001-of-00003.gguf`). */
  shards?: Array<{ name: string; sha256?: string }>;
  mmproj?: { filename?: string; sha256?: string };
  huggingfaceRepo?: string;
  filename?: string;
  sha256?: string;
  disabledReason?: unknown;
  residentWeightBytes?: number;
  ssdStreamingSupported?: boolean;
  ssdStreamingBackends?: string[];
  streamingMemory?: unknown;
  prefillChunk?: number;
  maxLaunchCtx?: number;
  draftModel?: { filename?: string; backends?: string[] };
  visionEncoder?: { filename?: string };
}

export interface Ds4RuntimeHints {
  residentWeightBytes?: number;
  /** Whether ds4 can stream this entry on this host's backend. */
  ssdStreamingSupported?: boolean;
  /** The entry measures its streamed footprint, so the daemon sizes the expert cache itself. */
  streamingMeasured?: boolean;
  prefillChunk?: number;
  maxLaunchCtx?: number;
}

interface IndexedModel {
  sources: ChatModelSources;
  version?: string;
  blocks: Partial<Record<'llamaCpp' | 'mlx' | 'ds4', EngineBlock>>;
}

let indexCache: Map<string, IndexedModel> | null = null;

function loadIndex(): Map<string, IndexedModel> {
  if (indexCache) return indexCache;
  const path = join(gildeDataDir(), 'chat-models', 'index.json');
  const map = new Map<string, IndexedModel>();
  try {
    const idx = JSON.parse(readFileSync(path, 'utf8')) as {
      entries?: Array<{
        manifest?: {
          id?: string;
          version?: string;
          ollama?: unknown;
          llamaCpp?: EngineBlock;
          mlx?: EngineBlock;
          ds4?: EngineBlock;
        };
      }>;
    };
    for (const entry of idx.entries ?? []) {
      const man = entry.manifest;
      if (!man?.id) continue;
      // A `disabledReason` on the mlx block marks a known-broken MLX build.
      // Treat it as NO mlx source so `assertLocalEngineSource('mlx', …)`
      // errors clearly with a "use --provider llama-cpp" hint instead of
      // the model appearing MLX-capable and crashing on load.
      const mlxBlock = man.mlx;
      map.set(man.id, {
        sources: {
          ollama: Boolean(man.ollama),
          llamaCpp: Boolean(man.llamaCpp),
          mlx: Boolean(man.mlx) && !mlxBlock?.disabledReason,
          ds4: Boolean(man.ds4),
        },
        ...(man.version ? { version: man.version } : {}),
        blocks: {
          ...(man.llamaCpp ? { llamaCpp: man.llamaCpp } : {}),
          ...(man.mlx ? { mlx: man.mlx } : {}),
          ...(man.ds4 ? { ds4: man.ds4 } : {}),
        },
      });
    }
  } catch {
    // No / unreadable index — return an empty map so callers treat every
    // model as "unknown" and defer to downstream warm rather than crash.
  }
  indexCache = map;
  return map;
}

/**
 * The catalog's expected install identity for a model on one engine, or
 * `undefined` when the id / engine pair isn't in the index (cloud model,
 * unbuilt index, or an engine this model ships no weights for). Callers
 * treat `undefined` as "nothing to compare against" and leave the install
 * alone — never as "stale".
 */
export function chatModelInstallIdentity(
  modelId: string,
  engine: 'llama-cpp' | 'mlx' | 'ds4',
): ChatModelInstallIdentity | undefined {
  const id = normalizeChatModelCatalogId(modelId) ?? modelId;
  const model = loadIndex().get(id);
  if (!model) return undefined;
  const key = engine === 'llama-cpp' ? 'llamaCpp' : engine;
  const block = model.blocks[key];
  if (!block) return undefined;
  const fileSha256 =
    block.files?.length && block.files.every((file) => file.sha256)
      ? Object.fromEntries(block.files.map((file) => [file.name, file.sha256!]))
      : engine === 'llama-cpp'
        ? shardedLlamaCppFileSha256(block)
        : undefined;
  return {
    ...(model.version ? { catalogVersion: model.version } : {}),
    ...(fileSha256 ? { fileSha256 } : {}),
    ...(block.sha256 ? { sha256: block.sha256 } : {}),
    ...(block.huggingfaceRepo ? { huggingfaceRepo: block.huggingfaceRepo } : {}),
    ...(block.filename ? { weightsFilename: block.filename } : {}),
    ...(block.draftModel?.filename ? { draftFilename: block.draftModel.filename } : {}),
    ...(block.draftModel?.backends ? { draftBackends: block.draftModel.backends } : {}),
    ...(block.visionEncoder?.filename
      ? { visionEncoderFilename: block.visionEncoder.filename }
      : {}),
  };
}

/**
 * A sharded llama.cpp entry pins no single `sha256`, so without this every
 * catalog release of it, metadata-only ones included, read as new weights and
 * evicted the install: a Qwen3.8 Flash Next release that only dropped its MLX
 * source would have deleted and refetched 93 GB of unchanged shards. The
 * installer flattens shards into the model folder and records each by
 * basename, so they are keyed that way, with the vision projector beside them.
 * The drafter is left out: a drafter a release adds is topped up as a
 * sidecar, never treated as changed weights.
 */
function shardedLlamaCppFileSha256(block: EngineBlock): Record<string, string> | undefined {
  if (!block.shards?.length || !block.shards.every((shard) => shard.sha256)) return undefined;
  const out = Object.fromEntries(
    block.shards.map((shard) => [basename(shard.name), shard.sha256!] as const),
  );
  if (block.mmproj?.filename && block.mmproj.sha256) {
    out[basename(block.mmproj.filename)] = block.mmproj.sha256;
  }
  return out;
}

/** Test-only: drop the cached index so a test can rebuild it on disk first. */
export function _resetSourceIndexCache(): void {
  indexCache = null;
}

/**
 * The sources a chat-model ships, or `undefined` when the id isn't in the
 * catalog index (a cloud/CLI model id, or an index that hasn't been built).
 */
export function chatModelSources(modelId: string): ChatModelSources | undefined {
  const id = normalizeChatModelCatalogId(modelId) ?? modelId;
  return loadIndex().get(id)?.sources;
}

/** DS4 launch facts from the resolved catalog entry used by the product. */
export function chatModelDs4RuntimeHints(modelId: string): Ds4RuntimeHints | undefined {
  const id = normalizeChatModelCatalogId(modelId) ?? modelId;
  const block = loadIndex().get(id)?.blocks.ds4;
  if (!block) return undefined;
  const streamingSupported = ds4SsdStreamingSupported(block, process.platform);
  return {
    ...(block.residentWeightBytes !== undefined
      ? { residentWeightBytes: block.residentWeightBytes }
      : {}),
    ...(streamingSupported !== undefined ? { ssdStreamingSupported: streamingSupported } : {}),
    ...(block.streamingMemory !== undefined ? { streamingMeasured: true } : {}),
    ...(block.prefillChunk !== undefined ? { prefillChunk: block.prefillChunk } : {}),
    ...(block.maxLaunchCtx !== undefined ? { maxLaunchCtx: block.maxLaunchCtx } : {}),
  };
}

function sourceKeyFor(p: ChatProvider): keyof ChatModelSources | null {
  if (p === 'llama-cpp') return 'llamaCpp';
  if (p === 'mlx') return 'mlx';
  if (p === 'ds4') return 'ds4';
  return null;
}

/**
 * Throw a clear, actionable error when a *local-engine* provider is asked to
 * run a model that ships no weights for that engine. No-op for cloud / CLI
 * providers (no catalog source to check) and for unknown model ids (let warm
 * surface its own error). Call right after the effective provider + model id
 * are resolved, before warm.
 */
export function assertLocalEngineSource(provider: ChatProvider, modelId: string): void {
  if (!isLocalEngine(provider)) return;
  const key = sourceKeyFor(provider);
  if (!key) return;
  const sources = chatModelSources(modelId);
  if (!sources) return;
  if (sources[key]) return;

  const alt = sources.ds4 ? 'ds4' : sources.llamaCpp ? 'llama-cpp' : sources.mlx ? 'mlx' : null;
  const have = (['llamaCpp', 'mlx', 'ds4', 'ollama'] as const).filter((k) => sources[k]);
  const hint = alt
    ? ` It ships ${have.join(' + ')}; re-run with --provider ${alt}.`
    : ` It declares no local-engine source (${have.join(', ') || 'none'}).`;
  throw new Error(`Model "${modelId}" has no ${key} weights for --provider ${provider}.${hint}`);
}
