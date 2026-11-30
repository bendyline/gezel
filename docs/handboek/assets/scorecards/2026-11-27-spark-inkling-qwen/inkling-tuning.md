# Inkling 2 Mini in Gezel — onboarding and tuning (llama-cpp, DGX Spark)

2026-11-27. Thinking Machines Lab's Inkling 2 Mini (Apache 2.0, released 2026-11-20):
26.4B looped MoE (128 experts, 8 active; layers 6-17 run three times, 5.4B effective
active parameters), text + image, 1M context, its own DSpark block drafter. Runs on
llama.cpp v1.1.0 (native 0.1.65), which added `inkling2_loop` (#32694, #32704), the
DSpark drafter (#32218) and an Inkling chat parser.

## Verdict

It works well in Gezel on v1.1.0. The catalog entry `inkling2-mini-26b-nvfp4` passes
preflight and the 20-scenario tuning set 20/20 at its seeded defaults. Two memory
facts of this architecture would have hurt users if missed, and both are handled:
gezel now prices its looped KV cache correctly (code change), and the entry pins the
launch shape that keeps llama.cpp's oversized attention compute buffer bounded.
The three-round scorecard against Qwen 3.8 27B is in
`evals/runs/inkling-qwen-2026-11-27/REPORT.md` (Inkling 116/129, Qwen 124/129).

## Catalog entry (gilde, uncommitted)

`../gilde/authoring/chat-models/inkling2-mini-26b-nvfp4.json` and the generated
`data/chat-models/in/inkling2-mini-26b-nvfp4/` (gilde validate: 0 findings;
check-authoring 0 errors; lint-models clean; gezel lint-manifests 0 errors).

- llama.cpp: `ggml-org/Inkling-2-Mini-GGUF@0bdc5806` `Inkling-2-Mini-NVFP4.gguf`
  (17.6 GB; the original NVFP4 experts kept bit for bit, rest Q8_0), mmproj Q8_0,
  `excludeBackends: ["metal"]` (Macs run the MLX build).
- Drafter: `unsloth/Inkling-2-Mini-GGUF@8078d149` `dspark-Inkling-2-Mini-Q8_0.gguf`
  (mainline DSpark format), CUDA only, `draft-dflash` nMax 2. v1.1.0's `draft-dflash`
  dispatches every DFlash-family head by the drafter's variant, so no gezel change.
- MLX: `mlx-community/Inkling-2-Mini-4bit@9c0e2960` (routed experts keep their
  original NVFP4/MXFP8; attention, embeddings and head 4-bit affine; vision BF16).
  Needs mlx-vlm 0.8.1 (the Mac test in progress). No MLX drafter: mlx-vlm 0.8.1 loads
  Inkling's bundled DSpark as kind `dflash`, and gezel's MLX sidecar wires only `mtp`
  (`spec_decode.py`: "only mtp is wired"); gilde's schema likewise only accepts `mtp`.
  Wiring the dflash round loop there would be the follow-up (mlx-vlm's PR measured
  +14% to +51% decode on an M5 Max).
- Style `other` / `think` / `function-call`; behaviors and five profiles seeded from
  Kolibri 1.1 (same family shape, ~3.4B active MoE, same `reasoning_effort`
  vocabulary: none/minimal/low/medium/high/xhigh/max). Sampling per Unsloth's run
  guide: temperature 1.0, no truncation (top_p 1, top_k 0, min_p 0). Effort medium,
  thinking budget 8192 (bounded, per the model card's warning about reasoning loops).
- Measured memory: `residentBytes` 26.8e9 (working set without KV at 2 x 256K,
  ubatch 128), drafter `residentBytes` 3.3e9.
- `tuning.engine.llamaCpp`: `ubatchSize` 128, `contextSize` 262144 (see below).
- `minGezelVersion` is a placeholder (1.26365), as on the Kolibri draft: set it to the
  first release whose native pin includes llama.cpp v1.1.0 and whose MLX pin is 0.8.1.
  Older builds cannot load `inkling2_loop`.

## Memory: two things Inkling does differently

1. **Looped KV.** llama.cpp allocates 24 + 2 x 12 = 48 cache slots (each pass of the
   core keeps its own cache): 8 global layers at full context and 40 windowed
   (1024 + ubatch cells). Gezel read only `block_count` (24) and `num_loops` (a
   whole-stack loop), so it priced the global cache at half. Fixed in inference
   (uncommitted): `GgufSummary.loopSpan` from `<arch>.loop.{start,end,count}`, a
   per-layer pass count in every KV estimator, threaded through all 13 call sites,
   and the MLX `config.json` reader (`local_layer_ids`, `loop_config`). Verified
   against llama.cpp's own log: `llama_kv_cache: size = 2048.00 MiB (65536 cells, 8
   layers)` and `240.00 MiB (1536 cells, 40 layers)` match the new estimate exactly.
   Tests in service `gguf-metadata.test.ts`, `offload-planner.test.ts`,
   `mlx/model-geometry.test.ts`.
2. **Attention compute buffer.** Even with flash attention enabled, v1.1.0 reserves
   about n_ctx_seq x ubatch x 24 heads x 8 bytes for Inkling's attention (two f32
   score-sized tensors): 25.6 GB at 256K and ubatch 512, about 49 GB at the 509K a
   slot was first granted. Before the entry pinned its launch, gezel admitted 2 x 509K
   and llama-server took ~95-99 GB of 121; the bench's memory watchdog killed it
   during a 14K-token prefill. The buffer scales with ubatch while prefill barely
   moves (256K context: ub 512 / 256 / 128 = 25.6 / 12.8 / 6.4 GB compute and
   454 / 442 / 428 t/s prefill), so the entry sets ubatch 128 and a 256K per-turn cap,
   and its measured `residentBytes` includes the 6.4 GB. Worth an upstream report;
   gezel's planner has no compute-scales-with-context term for any model.

Gezel now plans 4 slots x 262144, ubatch 128, DSpark nMax 2, mmproj: about 60 GB on
this box, comparable to the other models here.

## Engine measurements (bare llama-server, gezel's captured launch, `native-0.1.65-2026-11-26/inkling/`)

| Variant | Code decode (T=0) | Reasoning decode (T=1) | Long-context decode | Prefill 14K |
|---|---|---|---|---|
| NVFP4, no drafter | 38.6 t/s | 38.1 | 34.2 | 432 |
| NVFP4, DSpark nMax 2 | 51.1 | **47.9** | **41.1** | 430 |
| NVFP4, DSpark nMax 3 | 51.1 | 44.7 | 40.4 | 430 |
| NVFP4, DSpark nMax 5 | 45.7 | 40.4 | 36.3 | 427 |
| NVFP4, DSpark nMax 7 | 41.8 | 35.6 | 32.0 | 426 |
| UD-Q4_K_XL, DSpark nMax 3 | 46.5 | — | 40.8 | 430 |
| UD-Q4_K_XL, no drafter | 38.6 | — | 34.7 | 434 |

NVFP4 and UD-Q4_K_XL run at the same speed; NVFP4 keeps the shipped weights (KLD
0.0029 vs BF16 per ggml-org) where UD-Q4_K_XL measures 0.0107 vs Q8_K_XL (Unsloth).
Prefill is modest for the size (~430 t/s, against ~915 for Qwen 3.8 27B).

Functional battery through gezel's launch: plain answer, tool call (streamed and not),
nested-object arguments, tool-result round trip, vision (reads the invoice number and
colors), `reasoning_effort` none and high, a reasoning budget — all pass, and no
Inkling special token ever leaked into content. One earlier run called an unoffered
tool (`list_events`) on the nested-arguments prompt; the next three runs did not.

## Tuning (`LEVERS.md`)

Arm A (the seeded defaults) passed the tuning set 20/20 in 1 h 23 m: core 11/11
(35 min; Qwen took 22 min on the same build), productivity-smoke, developer-smoke and
complex-work-smoke 3/3 each, including authoring and running a gated 3-step
craftbook. No ramble detection, reasoning-budget stop, salvage, repeat-loop abort,
parser failure or markup leak in any daemon log. With nothing failing there was no
failure for a second lever to fix, so the campaign converged at the baseline;
quality differences are left to the judged scorecard.

**Correction (found in scorecard round 1).** The tuning pass missed a framework gap
because every trial recovered from it: 10 constrained-turn aborts
(`ABORT-FIRED reason=immediate-write-no-tool-signal` and its repair variants; petshop 5,
schema-migration 3, codemod-sweep 2). On a constrained turn gezel sets
`enable_thinking: false` and pins every declared depth dial to `low`. Inkling's
template has no `enable_thinking` and maps `low` to effort 0.2, so it kept thinking
and was cut off at the 1,024-character limit before it could call the tool. Scorecard
round 1 then lost trials to it outright (Inkling 23 cut-offs in 24 trials, Qwen 0 in 15;
conflict-synthesis and wikipedia-research-brief failed on it). Even at `none` Inkling
writes 1-3K characters of analysis before a hard repair, so pinning the dial was not
enough on its own: arm B (`none` only, `B-constrained-none/`) passed 0/2 on those two
scenarios. Arm C (`C-engine-budget/`) adds LFM2.5-24B's engine-budgeted allowance
(a 1,024-token engine reasoning budget, a 6,144-character guard and a 90 s no-signal
window) and passed 2/2. Fix (committed in f6fe5ac2, core `local-loop`):
`constrainedTurnReasoningDepth(model)` in `reasoning-depth.ts` pins Inkling's dials to
`none`, read from `body.model`, so llama.cpp and MLX share it, and
`usesEngineBudgetedConstrainedReasoning` in `llama-cpp-session.ts` admits Inkling to the
allowance. Tests in `reasoning-depth.test.ts` and `llama-cpp-session.test.ts`. Inkling's
round-1 core and productivity cells were re-run on the fix (21/24 before, 24/24 after);
the first copies are kept under `pre-fix/`.

The fix reduces the cut-offs rather than removing them: 18 in the 72 core and
productivity trials across the three rounds, against 23 in the 24 before (about three
quarters fewer per trial), and none decided a trial. The remaining ones hit the
6,144-character guard with `reasoningEffort: "none"` and `reasoningBudgetTokens: 1024` on
the request, for example ~6,100 characters in 33 s on a conflict-synthesis repair turn
(about 1,450 tokens). So on v1.1.0 Inkling's `none` is not off, and the engine's
reasoning budget did not stop it at 1,024 tokens. Worth a bare-engine check of
`reasoning_budget_tokens` with Inkling's parser.

## Not done

- MLX: untested here (no Mac). Metal NVFP4 for llama.cpp exists in v1.1.0 but is
  unmeasured, hence the exclusion.
- Effort low/high arms: skipped once the baseline saturated the tuning set.
