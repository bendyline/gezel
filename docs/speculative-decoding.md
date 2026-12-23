# Speculative decoding on llama.cpp

A drafter proposes a few tokens, and the model checks them all in one step.
Every token the person sees is one the model itself accepted, so speculation
changes speed and memory, never what the model says. This document is the
contract for how a catalog entry turns it on, and how the launch keeps a
drafter from ever costing a working model. The decision and its alternatives
are in [ADR 0030](decisions/0030-per-backend-speculation.md).

Gezel runs two kinds on llama.cpp:

- **MTP** (`draft-mtp`) uses the model's own multi-token-prediction head. Qwen
  3.8 27B ships one inside its GGUF. It needs no extra download, and a
  confirmed head turns it on with no catalog setting at all.
- **DFlash2** (`draft-dflash`) uses a separate block-diffusion drafter, a
  small GGUF trained for one base model. One file serves every quantization
  of that model.

## What a catalog entry declares

Speculation lives in two places, because Gilde keeps tuning on the item and
download payloads on each version:

```jsonc
// tuning.engine.llamaCpp (the item's manifest.json)
"spec": {
  "mtp": true,
  "nMax": 4,
  "byBackend": { "cuda": { "type": "draft-dflash", "nMax": 4 } }
}

// llamaCpp (versions/<v>/manifest.json)
"draftModel": {
  "huggingfaceRepo": "incoai/Qwen3.8-27B-DFlash2-GGUF",
  "revision": "144eb06583b4fb0b6e54bc814b16a206a240f4d2",
  "filename": "Qwen3.8-27B-DFlash2-Q4_K_M.gguf",
  "sha256": "d169ad335929adc0d77e10e2523f968f3e75f547637ad739b0a137ccde111b5f",
  "sizeBytes": 1143006816,
  "backends": ["cuda"],
  "residentBytes": 2852126720
}
```

- `spec` is the block every backend uses. `spec.byBackend.<backend>` overlays
  `type`, `nMax` and `sampling` for a backend the speculation was measured on.
  Read it through `llamaCppSpecForBackend` ([core llama-cpp-spec.ts](../packages/core/src/llama-cpp-spec.ts)).
- `draftModel.backends` limits the drafter to those backends. Elsewhere it is
  neither downloaded, nor part of the payload fingerprint, nor a reason to
  offer an update. Read it through `llamaCppDraftModelApplies`.
- `draftModel.residentBytes` is the drafter's measured cost: GPU memory
  against the same launch without speculation. Read it through
  `llamaCppDraftResidentBytes`.

## The rules

1. **Speculation is per backend.** A drafter is turned on only for backends it
   was measured on: CUDA for the entries measured on the Spark, ROCm and
   Vulkan for Muse Glimmer, and Metal for Muse Glimmer 1.5 and LFM3 (see
   [Entries with a drafter](#entries-with-a-drafter)). The gain differs by
   backend and by model (see [AMD results](#amd-rocm-and-vulkan)): the 27B's
   drafter is barely ahead of MTP on Vulkan, and Bolt E4B's slows Vulkan
   decode as the context grows.
   Every other backend, and any build that predates `byBackend`, keeps the
   base block. An unknown backend (an external server, a host whose probe has
   not run) is treated as untested.
2. **A missing drafter never fails a launch.** A live Gilde update can deliver
   the new tuning before the person updates the model, so the drafter is
   often absent. `resolveSpecDraft` ([spec-draft.ts](../packages/inference/src/providers/llama-cpp/spec-draft.ts))
   falls back to the base block when it needs no drafter, and to no
   speculation otherwise. A draft algorithm with no draft model is a fatal
   llama-server launch, which is why this is settled before the argv is built.
3. **The right file reaches the right algorithm.** engine-flags passes the
   installed sidecar to any `draft-*` type, so a target with its own MTP head
   would otherwise load its DFlash2 drafter as an MTP head.
   `llamaCppSidecarLoads` decides: a drafter algorithm always loads it, MTP
   loads it only as a separate MTP assistant (Gemma 4), and a target with its
   own head never does.
4. **A drafter is priced, and the target window wins over it.** The launch,
   the Settings preview and the installed-model badges price it at
   `residentBytes`, or estimate it from the file (weights × 1.1 plus
   `LLAMA_CPP_DRAFT_CONTEXT_BYTES`, [model-fit.ts](../packages/core/src/model-fit.ts)).
   If the drafter would make the launch cap the target window (the entry's
   `contextSize`, the 64K default, or the person's own size), drop to a
   coarser KV cache, or stop fitting, the launch leaves it out
   (`drafterCostsContext`). On a discrete card it also goes when the model
   beside it, at that window and one slot, would not fit in the graphics
   memory free right now (`drafterCostsGpuResidency`), which is the reading
   device admission charges the launch against. Checked against the card's
   total alone, the drafter stayed and admission refused a model that starts
   without it: the 74B Bolt and the 27B on a 32 GB card beside a desktop
   holding 6.5 GB. Both offload planners count a loaded drafter as GPU memory
   beside the target's own weights. Above the target it is paid for like any
   resident memory: adaptive sizing grows the window into what is left, and
   may give up a slot. On a 40 GB card the 27B's grown window falls from
   about 248K tokens to 214K with its drafter. Catalog rows and
   recommendations price models without their drafter, since a drafter that
   does not fit is dropped, never a reason to refuse the model.
5. **A failing drafter is dropped, not quarantined.** Drafter formats have
   changed between engine releases. If a start with a catalog drafter fails,
   or the engine later exits unexpectedly with one loaded, `brokenDrafters`
   records the engine and drafter pair and the retry runs without it for the
   rest of the daemon's life. Without this, three such starts would read as a
   build that cannot run and quarantine the whole GPU backend.
6. **The person's choice wins.** An explicit `llamaCppSpecType` in Settings
   replaces the catalog's choice. The overlay's `nMax` and `sampling` stand only
   when the person chose the overlay's own type, so MTP never inherits tuning
   measured for a drafter. Settings shows the catalog's choice as "Auto — the
   model's own setting".
7. **Sibling quants share one drafter.** When another installed quant of the
   same model already verified the drafter, install hard-links that file
   instead of downloading it again. Each model's folder stays complete, so
   deleting one quant leaves the other whole. A volume that cannot link
   downloads.
8. **Older builds skip the version.** A build that predates this contract
   drops `byBackend` and `backends`, then hands the DFlash2 file to MTP. Every
   version that adds a drafter therefore sets `versionMinGezelVersion`, and
   older builds stay on the previous version.

## Measured results

llama.cpp v0.9.0 (native-v0.1.61), CUDA, an RTX Spark N1X (Blackwell, 40 GB
GPU share), greedy drafting, n=4. Decode is tokens per second over nine
workloads (prose, code and tool calls; greedy and sampled; 27K- and 91K-token
prompts), as a geometric mean against the configuration named.

| Model | Against | DFlash2 | Drafter cost after use |
| --- | --- | --- | --- |
| Qwen 3.8 27B Q4 | MTP n=4 | 1.15x | +2,711 MiB (MTP +2,198 MiB) |
| Muse Glimmer 30B Q4 | no speculation | 1.64x | +2,483 MiB |
| Nemotron 3.5 Bolt E4B Q4 | no speculation | 1.52x | +2,025 MiB |

Drafter cost is GPU memory after a long-prompt workload against the same
launch without speculation. Muse and Bolt have no MTP head, so they ran
without speculation before.

### MTP sidecars on the DGX Spark

Some models ship their MTP head as a separate GGUF instead of inside the
weights. llama.cpp v1.1.1 (native-v0.1.66), CUDA, an NVIDIA GB10 (121 GB
unified memory), greedy drafting, the production launch (1M-token window,
four slots), no-speculation controls within 6% (2026-12-09,
`evals/runs/mtp-drafters-2026-12-09/`):

| Model | Head | `nMax` | Short decode | Long-context decode | Accepted | Drafter cost after use |
| --- | --- | --- | --- | --- | --- | --- |
| Qwen4 35B-A3B Q4 | `mtp-Qwen4-35B-A3B-Q4_0` | 2 | 1.69x (52-55 → 89-91 t/s) | 1.55x (51-53 → 80-81) | 75% / 65% | +5,440 MiB |
| | | 3 | 1.58x | 1.30x | 55% / 42% | |
| | `mtp-Qwen4-35B-A3B-Q8_0` | 2 | 1.48x | 1.37x | 75% / 64% | |
| | | 4 | 1.16x | 0.97x | 43% / 32% | |

The Q4_0 head accepts as many drafts as the Q8_0 one and is faster to run.
Longer drafts are accepted less often and lose: at n=6 the long-context
decode was slower than without speculation. Most of the drafter's cost is
its own KV cache (2.5 GiB at a 1M-token window), so it is smaller at smaller
windows. The drafted output repeats the no-speculation output up to near-tie
word choices, as on the 27B.

The other Qwen4 quants, measured the same way (no-speculation controls within
7%). Unsloth's builds carry the MTP head inside the GGUF, so they need no
sidecar and run MTP whenever it is on; their head was accepted more often than
the separate Q4_0 head. Each entry sets `nMax` 2: n=3 decodes short replies
faster on the unsloth builds but loses at long context, where agent turns run.

| Entry | Head | Short decode, n=2 | Long-context decode, n=2 | Accepted |
| --- | --- | --- | --- | --- |
| `qwen4-35b-a3b-q2` (unsloth UD-Q2_K_XL) | built in | 1.70x (63 → 108 t/s) | 1.46x (61 → 88) | 89% / 72% |
| `qwen4-35b-a3b-q3` (unsloth UD-Q3_K_XL) | built in | 1.72x (57 → 97) | 1.53x (53 → 81) | 90% / 68% |
| `qwen4-35b-a3b-q8` (ggml-org Q8_0) | `mtp-Qwen4-35B-A3B-Q4_0`, shared with the Q4 | 1.52x (50 → 76) | 1.46x (48 → 70) | 76% / 69% |

Qwen 3.8 Flash Next's MTP heads (`unsloth/Qwen3.8-Flash-Next-GGUF`, `MTP/`)
do not load on v1.1.1: the `shared-` heads need tensor borrowing the engine
lacks (`tensor 'token_embd.weight' not found`), and the self-contained ones
abort on the first decode (`GGML_ASSERT(buffer)` in `llama_kv_cache::set_input_k_idxs`,
with one slot or three). Its entry runs without speculation; recheck on the
next native bump.

Per-quant and tuning results:

- n=4 is best on every model: n=3, 6 and 7 are slower on the 27B and n=5
  ties; Muse loses 8% at n=5 and 13% at n=6; Bolt loses 4% at n=6.
- Probabilistic draft sampling gained 2% on the 27B and 4% on Muse: more on
  sampled prose and tool calls, less on creative writing and long-context
  code. Greedy, the upstream default, stays.
- The drafter's cost does not depend on context or quant: on v0.8.0 it was
  within 10 MB across Q2, Q4 and IQ1-S, and within 60 MB of the 244K-token
  figure at a small window. Every DFlash2 drafter's layers use a sliding
  window, so its KV cache stays small.
- `--spec-draft-n-ubatch 256` saved 228 MiB on the 27B, 241 MiB on Muse and
  528 MiB on Bolt at the same speed, and turning off backend sampling changed
  nothing. Neither is wired yet; the first is the obvious next saving.
- Every 27B quant gains over MTP, A-B-B-A at a 64K window: Q2 1.16x, Q3
  1.17x, Q4 1.15x, Q6 1.18x, Q8 1.18x. All of them use the Q4_K_M drafter:
  the Q8_0 drafter was 3% slower even on the Q8 target.
- IQ1-S has no MTP head and gained 1.03 to 1.16x on v0.8.0 for 2.4 GB, so it
  gets no drafter.

Whole turns gain less than decode, because speculation does nothing for
prefill. On a 13-turn tool loop that reads twelve 1.5K-token results
(A-B-B-A, v0.9.0):

| Model | Loop time | Prefill |
| --- | --- | --- |
| Qwen 3.8 27B Q4, MTP → DFlash2 | 61.2 s → 60.6 s (about 4.5% at equal output) | 39.1 s → 38.6 s |
| Muse Glimmer 30B Q4, none → DFlash2 | 78.7 s → 51.2 s (1.54x) | 31.9 s → 34.1 s |
| Nemotron 3.5 Bolt E4B Q4, none → DFlash2 | 35.1 s → 24.3 s (1.45x) | 5.6 s → 9.1 s |

Bolt's drafter is large beside a 4B target and cuts its prefill by 40% (by
2% on the 27B, which MTP already slows by 5%), yet the loop still runs 1.45x
faster. On v0.8.0 the 27B's real evals gained about 8% per turn, with no
reproducible change in pass rate or output distribution.

On v0.9.0, through the shipped path (the Gilde entry, the installed drafter,
the daemon's own launch), ten core evals on the 27B Q4 decoded 1.18x faster
than MTP (geometric mean; 1.10 to 1.24x per scenario) at equal GPU clocks and
equal prefill. Nine passed against ten. The miss was data-wrangle, which fails
under MTP too: across every run of it on this machine, MTP passed 8 of 11 and
DFlash2 3 of 8 (Fisher p ≈ 0.14), with the same two failures each time, a
dedup count one or two short and an unsorted pair. Replayed greedily at 20K
to 23K tokens of a failing data-wrangle session, DFlash2 matched MTP's
output exactly on two contexts and left the no-speculation baseline within
four characters of MTP on the third, each time at a near-tie word choice.
The baseline repeated exactly, so the drafter changes nothing MTP's batched
verification does not.

### AMD (ROCm and Vulkan)

llama.cpp v0.9.0 (native-v0.1.61) on an AMD Radeon AI PRO R9700 (RDNA4, 32
GB), Windows, the ROCm and Vulkan builds, one slot at a 64K window with f16
KV. Seven workloads (prose, code and tool calls, greedy and sampled, and a
25.7K-token prompt), A-B-B-A with a fresh server per arm; every pair of
repeats agreed within about 1%. Decode is a geometric mean against the
configuration named.

| Model | Against | ROCm | Vulkan |
| --- | --- | --- | --- |
| Qwen 3.8 27B Q4, MTP n=3 | MTP n=4 | 1.08x | 1.19x |
| Qwen 3.8 27B Q4, DFlash2 n=3 | MTP n=3 | 1.08x | 1.02x |
| Muse Glimmer 30B Q4, DFlash2 n=3 | no speculation | about 1.54x | about 1.88x |
| Nemotron 3.5 Bolt E4B Q4, DFlash | no speculation | 1.38x, prefill -43% | 0.88x |
| Nemotron 3.5 Bolt 74B, DFlash n=7 | no speculation | 1.52x | 1.18x, prose 0.78x |
| Nemotron 3.5 Bolt 74B, DFlash n=3 | no speculation | 1.54x | 1.28x |

- **Shorter drafts win on Vulkan** for every model and both algorithms. Muse
  gains 1.30x from n=3 over n=4 there (1.12x on ROCm), and the 74B's n=3 is
  never below no speculation where n=7 loses 22% on prose. It is not
  ggml-vulkan's vector-matmul column limit, which is 8 at this revision.
- **Prefill held up.** The 27B and Muse drafters cost 0 to 1% prefill on
  both backends; upstream's halved Vulkan prefill did not reproduce. Bolt
  E4B's drafter alone cuts it by 43%.
- **Bolt E4B collapses on Vulkan as context grows**: 113 to 23 tok/s from 1K
  to 26K tokens with its drafter, against 127 to 105 without. ROCm does not.
  Its drafter is the older DFlash format with BF16 weights; the DFlash2
  drafters do not show it.
- **Drafters cost more on ROCm** than the CUDA figures: after the long
  prompt, 2,826 MiB on the 27B, 2,748 on Muse and 2,690 on Bolt E4B (Vulkan
  2,564, 2,424 and 1,935). The 74B's costs 2,829 MiB at n=7 on ROCm and
  2,138 at n=3; Vulkan 2,498 and 1,818.
- **Muse holds its gain at long context.** Against no speculation at 1K,
  14K, 43K and 86K-token prompts: Vulkan 1.98x, 1.75x, 1.90x and 1.75x;
  ROCm 1.74x, 1.49x, 1.54x and 1.38x.
- **Whole turns gain too.** On the 13-turn loop (twelve 1.5K-token
  excerpts, greedy, identical output in every arm), Muse's loop time fell
  from 70.6 s to 49.1 s on Vulkan (1.44x) and from 67.8 s to 49.9 s on ROCm
  (1.36x). Prefill rose 1% and 4%.
- **Real evals agree.** Four core scenarios on Vulkan (tictactoe,
  schema-migration, symptom-debug, conflict-synthesis), one trial each:
  Muse decoded 33 tok/s without its drafter and 64 to 79 with it (2.09x
  geometric mean), prefill within 3%. Four passed with the drafter and three
  without; the miss was a schema-migration repeat-loop abort, which the
  drafter arm hit too before recovering, so one trial says nothing about it.
- **Through the daemon,** with the desktop holding 6.5 GB of the card, Muse
  keeps its drafter at a 106K window, the 27B leaves it out (26.0 GiB needed
  against 25.5 free), and so does the 74B: the launch prices it about 2 GiB
  above what it uses, the safe direction.

### Metal (Apple silicon)

llama.cpp v1.2.0 (build 13368), Metal, an M5 Max (128 GB unified memory),
one slot at a 64K window with f16 KV, 2026-12-18. Muse Glimmer 1.5 with
Meta's own drafter (`dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf`, which
llama.cpp loads as DFlash2). Three workloads (code, prose and JSON, 1,500
tokens each, sampled at temperature 1, low reasoning), A-B-B-A with a fresh
server per arm. The two no-speculation arms agreed within 5%, and the three
n=4 runs varied by about 10% each way, so read the figures as averages.

| Workload | No speculation | DFlash2 n=4 | Gain | Accepted (first n=4 run) |
| --- | --- | --- | --- | --- |
| Code | 17.3 t/s | 37.8 t/s | 2.19x | 83% |
| Prose | 15.8 t/s | 17.8 t/s | 1.13x | 26% |
| JSON | 15.0 t/s | 22.0 t/s | 1.47x | 42% |
| 25.5K-token prompt | 25.4 t/s | 34.2 t/s | 1.35x | |

- **n=4, not Meta's 15.** At n=15 code reached 52.6 t/s, but prose fell to
  13.0 t/s (8% accepted), below no speculation. n=3 and n=5 to 14 were not
  measured.
- **Prefill held up**: 427 against 426 t/s on the 25.5K-token prompt, and
  both arms found the fact planted in it.
- **The drafter costs 2.43 GiB** of GPU memory after the long prompt (16.56
  against 18.99 GiB in use, read from the AGX accelerator's
  `In use system memory`). `residentBytes` rounds it up to 2,512 MiB.
- **Through the daemon**, three smoke scenarios (tictactoe,
  tool-routing-image, symptom-debug) loaded the drafter from the entry and
  passed, one trial each. 45 to 91% of drafts were accepted over the agent
  turns, and tool calls parsed as they did without it.

#### LFM3 1.7B

Same engine, chip and launch, 2026-12-22, with Liquid's own drafters
(`LiquidAI/LFM3-1.7B-DFlash2-GGUF` and `-DSpark-GGUF`, both loaded through
`draft-dflash`) against the QAD Q4_0 target. Greedy output matched
no speculation exactly for both drafters on every prompt tried.

The machine was in use and requests without a drafter ran at anything from 58
to 282 t/s, so both servers stayed loaded, each request went to both back to
back in alternating order, and the figures are medians of the paired ratios
(95% bootstrap interval in brackets).

Replaying 29 requests captured from Gezel's own tictactoe run (3.7K to 17.7K
tokens of context, the daemon's launch flags and sampling, answers capped at
600 tokens), twice:

| Context | Requests | DFlash2 n=5, decode |
| --- | --- | --- |
| Under 8K tokens | 16 | 1.33x |
| 8K to 12K | 18 | 1.54x |
| Over 12K | 24 | 1.06x |
| All, first and second replay | 29 each | 1.30x [1.18-1.41], 1.24x |

In the second replay two no-speculation arms both decoded at 152 t/s, against
194 t/s with the drafter, and the whole replay took 101.8 and 103.7 s against
84.4 s (1.2x). Every reply was identical in both replays.

Synthetic prompts yield fewer tokens per pass (2.7 to 3.0, against 3.3 on
Gezel's requests) and show where it loses:

| Context | n=5 | n=3 |
| --- | --- | --- |
| None | 1.30x [1.11-1.40]: tool calls 1.52x, JSON 1.38x, code 1.15x, prose 0.83x | 1.12x |
| 8K tokens | 1.07x [0.99-1.13] | 0.96x |
| 25K tokens | 0.84x [0.80-0.99] | 0.92x |

- **The target is fast enough that a drafter has little to save.** It decodes
  at 250 to 280 t/s alone on an idle machine, and a pass with the drafter
  costs two and a half to three times as much, so a pass has to yield about
  that many tokens to pay for itself. The cost of a pass grows with the
  context, which is why the gain is gone by about 12K tokens and turns into a
  loss by 25K. Nothing in the runtime turns a drafter off as the context
  grows.
- **n=5 is the setting to keep.** n=3 was behind it at 0K and 8K, and n=8 and
  Liquid's own 15 were slightly below no speculation on short prompts.
- **DSpark was behind DFlash2** at every length in an earlier, noisier
  comparison, and lost about 20% behind a 25K-token prompt.
- **Prefill** was 9% slower with the drafter in the first replay and level with
  the two controls in the second, which differed by 10% themselves.
- **Through the daemon**, the installer fetched the drafter from the entry and
  the engine loaded it. tool-routing-image passed. Two tictactoe trials ran out
  of time still repairing broken page JavaScript, which is how the same
  scenario failed in November without a drafter.
- **The drafter costs 931 MB** after the long prompt, read per process with
  `footprint`; the two no-speculation arms agreed within 1 MB. `residentBytes`
  rounds it up to 944 MiB.

## Entries with a drafter

Greedy drafting, from the Gilde versions that set `minGezelVersion: 1.26312`
(the 74B's predates the contract; Muse Glimmer 1.5's first version sets
1.26350, and LFM3's 1.0.2 sets 1.26351, the first release with llama.cpp
v1.2.0):

| Entries | Drafter | Backends and `nMax` | `residentBytes` |
| --- | --- | --- | --- |
| `qwen3.8-27b-q2`, `-q3`, `-q4`, `-q6`, `-q8` | `incoai/Qwen3.8-27B-DFlash2-GGUF`, Q4_K_M (1.1 GB) | CUDA 4 | 2,720 MiB |
| `muse-glimmer-30b-q4` | `incoai/Muse-Glimmer-30B-DFlash2-GGUF`, Q4_K_M (1.6 GB) | CUDA 4; ROCm, Vulkan 3 | 2,752 MiB |
| `muse-glimmer-1.5-30b-q4` | `meta-models/Muse-Glimmer-1.5-30B-GGUF`, `dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf` (1.9 GB) | Metal 4 | 2,512 MiB |
| `lfm3-1.7b-q4` (1.0.2) | `LiquidAI/LFM3-1.7B-DFlash2-GGUF`, Q4_0 (0.2 GB) | Metal 5 | 944 MiB |
| `nemotron3.5-bolt-e4b-q4` | `nvidia/NVIDIA-Nemotron-3.5-Bolt-E4B-4GB-DFlash`, BF16 (0.7 GB) | CUDA 4 | 2,032 MiB |
| `nemotron3.5-bolt-74b-iq2` | `nvidia/NVIDIA-Nemotron-3.5-Bolt-74B-A9B-24GB-LiLiCorr-GGUF` (1.0 GB) | every backend 7; Vulkan 3 | 2,832 MiB |
| `qwen4-35b-a3b-q4` (1.0.2), `qwen4-35b-a3b-q8` (1.0.0) | MTP head `ggml-org/Qwen4-35B-A3B-GGUF`, `mtp-Qwen4-35B-A3B-Q4_0.gguf` (1.1 GB), as `spec.mtp` with the sidecar | CUDA 2 | 5,440 MiB |

`qwen3.8-27b-q4` also runs MTP at n=3 on ROCm and Vulkan; its other quants
keep n=4 there until they are measured.

Meta's own Muse repository has shipped a different DFlash drafter since
October 20; it is untested here.

## Adding a drafter to an entry

1. Bench the target with and without the drafter on each backend you can
   reach, A-B-B-A, with no-speculation controls that agree within 5%. Choose
   `nMax` from the sweep; keep greedy unless probabilistic wins everywhere.
2. Measure `residentBytes` as GPU memory after a long-prompt workload with
   the drafter, minus the same for `--spec-type none`, and round up to 16 MiB.
   Measure after use, not after load: DFlash2 allocates another 150 to 270
   MiB once decoding starts.
3. In the Gilde recipe, add `llamaCpp.draftModel` with `backends` and
   `residentBytes`, and the overlay in `releasePatch.tuning.engine.llamaCpp.spec`.
   Set `versionMinGezelVersion` to the first Gezel release with this contract,
   bump `version` past the newest version in `data/`, and build with
   `--release`. Then diff the new version manifest against the previous one.
   `--release` re-pins every repository in the entry, MLX included, and a
   moved repository can change files nobody meant to update. Keep each
   unchanged payload exactly as the previous version pinned it.
4. Re-verify drafters on every native bump. v0.9.0 changed how DFlash2 reads
   target features, and an older engine may not load a newer drafter.

Evals can force a drafter on a model whose entry does not have one:
`GEZEL_EVAL_LLAMA_SPEC_TYPE=draft-dflash` with `GEZEL_EVAL_SPEC_DRAFT_PATH`,
plus `GEZEL_EVAL_SPEC_DRAFT_N_MAX` and `GEZEL_EVAL_SPEC_DRAFT_SAMPLING`.

## Not covered

- Metal was measured on one M5 Max, for Muse Glimmer 1.5 and LFM3 1.7B; no
  other entry turns a DFlash2 drafter on there, and other Apple chips are
  untested. Both drafters are unmeasured on CUDA, ROCm and Vulkan, so those
  models run without speculation there.
- ROCm and Vulkan were measured on one RDNA4 card under Windows; other AMD
  generations, Linux, and Vulkan on Intel or NVIDIA are not. There is no
  Windows ARM64 Vulkan build to test with.
- `residentBytes` is one number for every backend and `nMax`, so it carries
  the largest measured cost. The 74B's 2,832 MiB is its ROCm n=7 figure, and
  overprices Vulkan at n=3 by about 1 GB.
- MTP's own memory is not priced: 1.3 GB on the 27B at a small window and
  2.2 GB at 244K tokens, because its head keeps a full-attention KV cache.
  The planner's headroom has absorbed it so far.
- `residentBytes` is measured with one slot, and on the hybrid 27B the
  drafter's rollback checkpoints add about 660 MiB for each further slot (Muse
  about 60, Bolt about 30). Every 27B launch logged on a 40 GB card ran one
  slot, because the adaptive window sheds slots to grow; a larger card that
  keeps several is underpriced by that much. A start that runs out of memory
  retries without the drafter, and a later crash leaves it out for the
  daemon's lifetime. Pricing it per slot is the next step.
- With every slot busy at once, a drafter gains less or loses: two 27B
  streams decode 48 tok/s together against 52 with MTP, and three Bolt
  streams 122 against 161 with no speculation. Muse still gains 1.4x at two.
  One active stream on a multi-slot engine keeps the full gain.
- Slot save and restore work with a drafter loaded (the drafter's state is
  saved with the slot), and so does a vision projector beside it.
