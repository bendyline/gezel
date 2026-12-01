/**
 * Single source of truth for the MLX Python venv spec — the venv name
 * and the package list `UvRuntime.ensureVenv` provisions.
 *
 * Two code paths provision this venv and they MUST request the
 * identical (name, packages):
 *
 *   1. The lazy first-chat path — `buildMlxProvider` awaits
 *      `ensureVenv` before spawning the engine.
 *   2. The parallel warm kicked off by `MlxModelManager` at install time,
 *      which
 *      overlaps the multi-minute uv/torch install with the model-
 *      weight download instead of paying it serially on the first turn.
 *
 * `ensureVenv` keys its idempotent fast-path on the (sorted) package
 * set, so any divergence between the two callers makes the second one
 * reinstall from scratch instead of hitting the warmed venv — which
 * defeats the entire point of warming. Funnel both through here.
 *
 * `torch` + `torchvision` are pinned on by default even though we never
 * compute in torch — `mlx-vlm` does inference in MLX directly. But many
 * catalog models (Qwen 3.5/3.6, future Gemma vision variants) ship a
 * `video_preprocessor_config.json`, which drives
 * `transformers.AutoProcessor.from_pretrained` to construct the model's
 * `*VideoProcessor` class — and those classes have hard
 * `requires_backends('torch', 'torchvision')` guards even when no video
 * is ever fed in. Without these two packages `mlx_vlm.utils.load()`
 * dies with `ImportError: <Class> requires the PyTorch library...`
 * before the engine reports ready. The Apple Silicon wheels are small
 * (~500 MB combined), so paying the disk cost universally is cheaper
 * than per-model gating.
 */

/** Default pin for the MLX backend. Advanced users override via
 * `config.mlxPackageSpec` (Settings → This Mac → Advanced).
 *
 * PINNED, not a floor. A floating `>=` spec previously pulled mlx-vlm 0.6.4
 * onto fresh machines and exposed a byte-fallback detokenizer regression in
 * ordinary Qwen output, killing the engine mid-turn and breaking tool calls.
 * The 0.6.6 line that replaced it carried the Laguna text architecture and was
 * compatibility-checked against Gezel's wrapper imports, Laguna tool
 * templating, Qwen byte-BPE streaming, and a real Gemma 4 generation.
 *
 * 0.6.14 was TRIED and REVERTED on 2026-08-18. The theory was that its
 * rewritten `BatchKVCache` would restore prompt-cache reuse — MLX was
 * re-prefilling every turn (23.5% hit rate, median 0 cached tokens). That
 * theory was wrong twice over: 0.6.6's `mlx_vlm.models.cache.BatchKVCache`
 * already implements `is_trimmable()`/`trim()` (an earlier check misread the
 * `mlx_lm` copy), and on 0.6.14 the cache did not improve — 20.8% hit rate,
 * still median 0 cached. Meanwhile a paired A/B on qwen3.8-27b-q4 measured a
 * large slowdown at unchanged 10/10 task success:
 *
 *     tictactoe   8.4 min -> 15.9 min      tankcombat  12.7 min -> 23.3 min
 *     probe throughput 55.8 -> 40.7 gen tok/s
 *
 * The re-prefill cause that bump chased was later found and fixed
 * gezel-side (roster-shaped cache identity + the §12b snapshot machinery
 * — docs/kv-prompt-caching-strategy.md).
 *
 * 0.6.17 (2026-08-28): bumped for MTP speculative decoding, and the bump
 * is correctness-forced — 0.6.6's MTP verify is measured-INEXACT (greedy
 * spec diverged from greedy no-spec; reports/mlx-mtp-rig-20260828.md),
 * and spec_decode.py refuses to arm speculation below 0.6.17. The line
 * also carries 0.6.15's batch-row isolation fix and 0.6.16's ArraysCache
 * per-token Metal buffer leak fix (measured: that leak fix does NOT cure
 * the vlm-tower decode slope under mlx_lm's BatchGenerator — 1.01 → 0.83
 * ms/tok per 10k ctx — so the text-tower split stays). Exactness and the
 * ~1.4x speedup are verified on-device for this list's resolved set
 * (mlx-lm 0.31.3 with mlx 0.32.0; the rig also verified mlx 0.32.2).
 *
 * 0.7.1 (2026-09-14): bumped for Qwen3.8 Flash Next (`qwen4_exp`). Its
 * Qwen4 implementation carries the sparse-attention cache/batch fixes and
 * the Qwen3.8 Conv3d layout correction that the checkpoint needs. Gezel's
 * exact wrapper combination was verified on an M5 Max with mlx-lm 0.31.3
 * and the resolved mlx 0.32.2: real sidecar generation + prompt-cache reuse,
 * plus a two-row Qwen4-Exp continuous-batch prefill/decode smoke. The full
 * 112 GB Flash checkpoint is separately catalog-qualified through 0.7.1's
 * external-PLE view: its 32,000,153,600-byte n-gram table stays disk-backed
 * instead of consuming the Metal working set. Do not treat the library pin
 * alone as proof that every community conversion is correct or fits.
 *
 * 0.7.12 (2026-11-05): the project moved to Neywa-Labs/mlx-vlm; same PyPI
 * name. It resolves mlx 0.32.4 (mlx-audio pins it exactly) and transformers
 * 5.22. Every private `speculative.mtp` helper the assisted round loop calls
 * is unchanged for Qwen 3.5; Gemma 4 targets now rebuild the drafter's shared
 * KV from committed caches, which `shared_kv_after_round` follows. Its
 * qwen3_coder parser keeps "null" as text in a string parameter, which
 * `tool_args_json.py` now mirrors. Verified on an M5 Max against 0.7.1
 * through the real sidecar: gemma4-e4b and qwen3.8-27b + MTP drafter render
 * identical prompt token counts and identical tool-call, JSON and vision
 * output; 0.7.1-written disk caches load and extend (Gemma 4 rotating,
 * Qwen 3.5 hybrid). Greedy MTP matches greedy no-spec on code at 0-30k
 * tokens; on prose both versions flip bf16 one-step ties (top-2 gap 0.125
 * nats), which two non-speculative decode paths also disagree on, so prose
 * is not an exactness probe. Clean A/B/B/A decode on qwen3.8-27b-q4: MTP on
 * the vlm tower at parity to 10k and +19% at 50k; vlm tower without MTP 2.0x
 * at 50k (7.3 -> 14.8 tok/s), now level with the mlx_lm tower; mlx_lm tower
 * 0.94x at 0-10k, within run-to-run noise.
 *
 * 0.8.1 (2026-11-26): adds only httpx (0.28.1 already present), so an
 * existing venv swaps one wheel. Every private `speculative` helper
 * spec_decode.py imports keeps its signature. Two upstream changes reach the
 * sidecar. Generation steps and upstream `_mtp_rounds` now run on one shared
 * per-thread stream, while `assisted_rounds` still drafts on the caller's.
 * And mlx_vlm's `apply_chat_template` no longer forces `enable_thinking`
 * off, so the vlm tower's no-kwargs render (the text-only fallback in
 * `_build_prompt`) now follows the template default like the mlx_lm tower:
 * on Qwen 3.5 that is thinking on (35 -> 71 prompt tokens); on Gemma 4 nothing
 * changes. Verified on an M5 Max against 0.7.12 with identical other packages:
 * gemma4-e4b, gemma4-12b, qwen3.8-27b (both towers, with and without the MTP
 * drafter, with and without vision) and ornith1.5-9b produce byte-identical
 * greedy output, prompt token counts, tool calls, JSON and vision answers,
 * two-row waves included. The only difference is the Qwen no-kwargs render
 * above. 0.7.12-written disk caches load and extend. Decode A/B/B/A plus
 * B/A/A/B: every config within -0.2% to +2.6%; Qwen 27B + MTP at 12k goes
 * 33.2 -> 33.6 tok/s once each pass's first launch is dropped (it reads
 * 10-20% fast whichever version it is).
 *
 * Keep upgrades explicit and re-sweep the MLX catalog whenever this pin
 * moves. */
export const MLX_DEFAULT_PACKAGE_SPEC = 'mlx-vlm==0.8.1';

/** Venv name passed to `UvRuntime.ensureVenv` (and its dir basename). */
export const MLX_VENV_NAME = 'mlx';

/**
 * The package list to install into the MLX venv. `packageSpec` is the
 * user's optional `config.mlxPackageSpec` override; when unset we pin
 * {@link MLX_DEFAULT_PACKAGE_SPEC}.
 */
export function mlxVenvPackages(packageSpec?: string): string[] {
  // `llguidance` backs decode-time tool-call grammars (see
  // providers/mlx/python/tool_grammar.py). It ships today as a transitive
  // mlx-vlm dependency, but pin it explicitly so the grammar safety net
  // can't silently vanish under a future mlx-vlm that drops it.
  //
  // `mlx-lm` is load-bearing twice over — the sidecar's batch engine
  // (`from mlx_lm.generate import BatchGenerator`) and the qwen3_5 text
  // tower both live there — and modern mlx-vlm no longer declares it as
  // a dependency (0.6.6 did, which is the only reason the old list
  // worked). Dropping this pin kills the batch engine at import time.
  // Keep it independent of mlx-vlm's deps.
  //
  // 0.32.2 (2026-12-01, from 0.31.3; swaps that one wheel, mlx stays 0.32.4).
  // Its cache classes dropped `meta_state`: offsets, windows and padding moved
  // into `state`, and `from_state` takes the state alone. That reaches only
  // mlx_lm's own classes, so only text-tower (qwen3_5) caches change shape;
  // cache_persist.py records each layer's API and treats a 0.31.3-written
  // text-tower cache as a miss (one re-prefill per session after the
  // upgrade). Verified on an M5 Max against 0.31.3 through the real sidecar:
  // gemma4-e4b, gemma4-12b + MTP, inkling2-mini and qwen3.8-27b + MTP (vlm
  // tower) give byte-identical greedy prose, code, thinking, flat and nested
  // tool calls, JSON, vision, two-row waves and cache reuse, and load
  // 0.31.3-written disk caches. ornith1.5-9b and qwen3.8-27b on the text
  // tower match on code, tool calls and JSON; some prose and long-prompt
  // answers take different wording partway through, so the text model's
  // numerics moved slightly (gaps not measured). Single-stream decode on
  // qwen3.8-27b + MTP: 42.4 vs 38.5 tok/s at 10k, 22.5 vs 21.5 at 40k.
  return [
    packageSpec ?? MLX_DEFAULT_PACKAGE_SPEC,
    'mlx-lm==0.32.2',
    'torch',
    'torchvision',
    'llguidance',
  ];
}
