import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createLogger } from '@bendyline/gezel';
import type { WindowedKvInput } from '../llama-cpp/offload-planner.js';

const log = createLogger('mlx');

/** `model_type` values of the Qwen4 architecture (QSA layers with a sparse indexer). */
const QWEN4_MODEL_TYPE = /^qwen4(?:_exp|_moe)?(?:_text)?$/;

/**
 * Attention geometry from an MLX model directory's `config.json` — the
 * safetensors-world equivalent of the GGUF header read, feeding the same
 * KV estimators (`estimateExactPerSlotKvBytesF16` /
 * `estimateWindowedKvLinearization`). Before this, MLX memory math could
 * only use the weights-scaled heuristic, which under-prices small dense
 * models ~3× and knows nothing about sliding-window layers.
 *
 * Shapes handled (fields live under `text_config` or `llm_config` on
 * multimodal configs, top-level otherwise):
 * - Dense full-attention (qwen3.5): `num_hidden_layers`,
 *   `num_key_value_heads`, `head_dim` (or hidden/heads).
 * - Sliding-window (gemma4): `layer_types` of
 *   `sliding_attention`/`full_attention`, `sliding_window`, SWA layers at
 *   `head_dim` × `num_key_value_heads`, global layers at
 *   `global_head_dim` × `num_global_key_value_heads`. The E-series also sets
 *   `num_kv_shared_layers`: mlx-vlm's `make_cache` builds caches only for the
 *   layers before the shared tail, so E4B holds 4 full-attention caches, not
 *   7 — pricing all 7 overstated its KV ~1.75x.
 * - Linear-attention hybrids (qwen3.6-a3b): `linear_attention` layers
 *   carry a small context-independent recurrent state; approximated as a
 *   window-capped layer with a synthetic 1024-token window — the right
 *   order of magnitude, and the full-attention layers dominate either
 *   way. Pricing such a hybrid with full math overstates ~4×.
 * - Qwen4 (`qwen4_exp` Flash Next, `qwen4_moe`, `qwen4`): its QSA layers (`full_attention` in the
 *   released config, `qwen_sparse_attention` in some converted configs) retain
 *   ordinary K/V plus raw sparse-indexer keys, compressed block keys, and
 *   MRoPE positions. The latter are folded into the global key width so
 *   context admission doesn't under-price the checkpoint's auxiliary cache.
 * - Nemotron-H (`nemotron_h`): 6 attention layers among 52 on the 30B, listed
 *   in fields of its own; the rest hold a fixed state or none. Priced as full
 *   attention, the 30B cost 52 KB a token instead of 6.
 * - Mistral 5 (`mistral_large5`): one shared K/V head on the `full_attention`
 *   layers, each with a sparse indexer that keeps `index_head_dim` more key
 *   elements per token. Its `linear_attention` layers hold a fixed state.
 *
 * Returns undefined (never guesses) when the layer count or head dims
 * are unreadable — callers fall back to the heuristic.
 */
export function readMlxModelGeometry(
  modelDir: string,
): Omit<WindowedKvInput, 'kvCacheType'> | undefined {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(join(modelDir, 'config.json'), 'utf8')) as Record<
      string,
      unknown
    >;
  } catch (err) {
    log.debug(`model geometry unreadable in ${modelDir}: ${String(err)}`);
    return undefined;
  }
  return mlxModelGeometryFromConfig(raw);
}

/** {@link readMlxModelGeometry} for a `config.json` already parsed (a model not yet downloaded). */
export function mlxModelGeometryFromConfig(
  raw: Record<string, unknown>,
): Omit<WindowedKvInput, 'kvCacheType'> | undefined {
  const nested = [raw.text_config, raw.llm_config].find(
    (config) => typeof config === 'object' && config !== null,
  );
  const cfg = (nested ?? raw) as Record<string, unknown>;
  const num = (key: string): number | undefined => {
    const v = cfg[key];
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
  };
  const blockCount = num('num_hidden_layers');
  if (!blockCount) return undefined;
  const headCountKv = num('num_key_value_heads');
  const headDim =
    num('head_dim') ??
    (num('hidden_size') && num('num_attention_heads')
      ? Math.floor((num('hidden_size') as number) / (num('num_attention_heads') as number))
      : undefined);
  if (!headCountKv || !headDim) return undefined;

  const localLayerIds = Array.isArray(cfg.local_layer_ids)
    ? (cfg.local_layer_ids as unknown[]).filter(
        (id): id is number => Number.isInteger(id) && (id as number) >= 0,
      )
    : undefined;
  if (localLayerIds?.length && !Array.isArray(cfg.layer_types)) {
    return inklingGeometry(cfg, blockCount, headCountKv, headDim, new Set(localLayerIds), num);
  }

  const layerTypes = Array.isArray(cfg.layer_types)
    ? (cfg.layer_types as unknown[])
    : nemotronLayerTypes(cfg);
  if (!layerTypes || layerTypes.length !== blockCount) {
    // Uniform full attention: every layer scales with context.
    return {
      blockCount,
      headCountKv,
      keyLength: headDim,
      valueLength: headDim,
    };
  }
  const boundedTypes = new Set(['sliding_attention', 'linear_attention']);
  const pattern = layerTypes.map((t) => boundedTypes.has(String(t)));
  if (!pattern.some(Boolean)) {
    return {
      blockCount,
      headCountKv,
      keyLength: headDim,
      valueLength: headDim,
    };
  }
  const globalHeadDim = num('global_head_dim') ?? headDim;
  const globalKvHeads = num('num_global_key_value_heads') ?? headCountKv;
  const modelType = String(cfg.model_type ?? raw.model_type ?? '');
  const rootModelType = String(raw.model_type ?? '');
  // Flash Next is `qwen4_exp`; the released Qwen4 models are `qwen4_moe` and
  // `qwen4` (dense), each with a `_text` language config. Same QSA cache.
  const isQwen4Exp = QWEN4_MODEL_TYPE.test(modelType) || QWEN4_MODEL_TYPE.test(rootModelType);
  // Released Qwen3.8 Flash Next configs call these `full_attention`; the
  // implementation class/cache calls them QSA. Accept the class-oriented
  // spelling too for converted checkpoints that expose it directly.
  const hasQwenSparseAttention = layerTypes.some(
    (type) =>
      String(type) === 'qwen_sparse_attention' || (isQwen4Exp && String(type) === 'full_attention'),
  );
  let globalKeyLength = globalHeadDim;
  if (isQwen4Exp && hasQwenSparseAttention) {
    const indexerKvHeads = num('indexer_kv_heads') ?? 1;
    const indexerHeadDim = num('indexer_head_dim') ?? 128;
    const indexerCompressRatio = num('indexer_compress_ratio') ?? 4;
    // QSAKVCache keeps one raw index key per token and one normalized block
    // key per `indexerCompressRatio` tokens. The 0.7.1 tower constructs
    // position ids as int64 and multimodal inputs can carry three MRoPE axes,
    // hence twelve f16-equivalent elements per token in the worst case.
    const auxiliaryF16ElementsPerToken =
      indexerKvHeads * indexerHeadDim * (1 + 1 / indexerCompressRatio) + 12;
    globalKeyLength += Math.ceil(auxiliaryF16ElementsPerToken / globalKvHeads);
  }
  if (modelType === 'mistral_large5') {
    globalKeyLength += Math.ceil((num('index_head_dim') ?? 0) / globalKvHeads);
  }
  const LINEAR_STATE_WINDOW_TOKENS = 1024;
  const slidingWindow = num('sliding_window') ?? LINEAR_STATE_WINDOW_TOKENS;
  const sharedKvLayers = num('num_kv_shared_layers');
  return {
    blockCount,
    headCountKv,
    headCountKvPerLayer: pattern.map((bounded) => (bounded ? headCountKv : globalKvHeads)),
    slidingWindow,
    slidingWindowPattern: pattern,
    ...(sharedKvLayers !== undefined ? { sharedKvLayers } : {}),
    keyLength: globalKeyLength,
    valueLength: globalHeadDim,
    keyLengthSwa: headDim,
    valueLengthSwa: headDim,
  };
}

/**
 * Nemotron-H lists its layers as `hybrid_override_pattern` ("MEMEM*…") or as
 * `layers_block_type` names. Only the attention layers grow with context: the
 * Mamba layers keep a fixed state, about 50 MB on the 30B, and the MoE layers
 * keep none. Both take the bounded price, which allows 138 MB for them.
 */
function nemotronLayerTypes(cfg: Record<string, unknown>): string[] | undefined {
  const blocks =
    typeof cfg.hybrid_override_pattern === 'string'
      ? [...cfg.hybrid_override_pattern]
      : Array.isArray(cfg.layers_block_type)
        ? cfg.layers_block_type
        : undefined;
  return blocks?.map((block) =>
    block === '*' || block === 'attention' ? 'full_attention' : 'linear_attention',
  );
}

/**
 * Inkling 2: local (sliding-window) layers are listed by index in
 * `local_layer_ids` with their own `swa_*` head shape, and `loop_config`
 * loops the core blocks `[core_start, core_end)` `num_passes` times. mlx-vlm
 * gives every layer visit its own cache (window-bounded on local layers), so
 * Mini's 24 blocks hold 48 caches: 8 global, 40 windowed.
 */
function inklingGeometry(
  cfg: Record<string, unknown>,
  blockCount: number,
  headCountKv: number,
  headDim: number,
  localLayerIds: Set<number>,
  num: (key: string) => number | undefined,
): Omit<WindowedKvInput, 'kvCacheType'> {
  const swaKvHeads = num('swa_num_key_value_heads') ?? headCountKv;
  const swaHeadDim = num('swa_head_dim') ?? headDim;
  const pattern = Array.from({ length: blockCount }, (_, layer) => localLayerIds.has(layer));
  const loop =
    typeof cfg.loop_config === 'object' && cfg.loop_config !== null
      ? (cfg.loop_config as Record<string, unknown>)
      : undefined;
  const loopInt = (key: string): number | undefined => {
    const v = loop?.[key];
    return Number.isInteger(v) ? (v as number) : undefined;
  };
  const start = loopInt('core_start');
  const end = loopInt('core_end');
  const count = loopInt('num_passes');
  return {
    blockCount,
    headCountKv,
    headCountKvPerLayer: pattern.map((local) => (local ? swaKvHeads : headCountKv)),
    slidingWindow: num('sliding_window_size') ?? num('sliding_window') ?? 1024,
    slidingWindowPattern: pattern,
    ...(start !== undefined && end !== undefined && count !== undefined
      ? { loopSpan: { start, end, count } }
      : {}),
    keyLength: headDim,
    valueLength: headDim,
    keyLengthSwa: swaHeadDim,
    valueLengthSwa: swaHeadDim,
  };
}
