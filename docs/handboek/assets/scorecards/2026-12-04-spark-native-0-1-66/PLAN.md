# Five-model scorecard on native 0.1.66 (llama.cpp v1.1.1), DGX Spark

Asked 2026-12-04: a 3-round scorecard (core, productivity, developer, complex-work) for
Qwen4 35B-A3B, MiniCPM5, Qwen 3.8 Flash Next, Qwen 3.8 27B, Inkling 2 Mini and Kolibri 1.1,
on the 0.1.66 binaries installed in `packages/app/native-bin/` (see
`../native-0.1.66-2026-12-04/REPORT.md`).

## Models

| Model | Catalog id | Notes |
|---|---|---|
| Qwen4 35B-A3B | `qwen4-35b-a3b-q4` 1.0.0 | Corrected entry (the committed one names files that do not exist); installed by gezel's installer |
| MiniCPM5 | `minicpm5-15b-a2.5b-q4` 1.0.0 | The largest MiniCPM5 (15B, 2.5B active). Entry valid; placeholder floor removed in the copy |
| Qwen 3.8 Flash Next | `qwen3.8-flash-next-iq4` 1.1.2 | llama.cpp IQ4_XS, 93.7 GB (not the ds4 Q2 build) |
| Qwen 3.8 27B | `qwen3.8-27b-q4` 1.0.7 | DFlash2 drafter, vision |
| Inkling 2 Mini | `inkling2-mini-26b-nvfp4` 1.0.0 | DSpark drafter, vision |
| Kolibri 1.1 | — | **Excluded.** v1.1.1 fails to load it (`tensor 'blk.0.ffn_gate_inp.weight' not found`, `smoke/kolibri-v111.log` in the native run); upstream PR #32891 is still open and core's v1.1.1 support table lists it unloadable |

## Catalog

`gilde/data`: `../gilde` at 26181e0d8 (clean), plus two local edits, indexes rebuilt with
gilde's `tools/build-index.mjs --root`:

1. `qwen4-35b-a3b-q4`: regenerated from a corrected recipe (3 shards at revision 06c1bf24,
   Q8_0 mmproj). See Finding 1 of the native report.
2. `minicpm5-15b-a2.5b-q4`: the placeholder `minGezelVersion: "1.99999"` key removed (dev builds
   ignore floors anyway; the legacy index the harness reads rejects `null`).

## Harness fix made for this run

`evals/src/model-sources.ts`: a sharded llama.cpp entry pinned no single sha256, so the warm
cache treated every catalog release of it, metadata-only ones included, as new weights. Flash
Next 1.1.2 only dropped its MLX source, yet the harness would have deleted and refetched
93 GB of identical shards. The expected identity now carries the shard and mmproj hashes by
basename (test in `model-cache.test.ts`).

## Memory-planning fix, then restart (2026-12-04 20:25–20:50)

The first attempt (18:44–20:25, Qwen4 core 11/11, MiniCPM5 core 10/11, Flash Next core 10/11,
Qwen 3.8 27B core interrupted) is kept in `superseded-pre-lazy-fix/`. The owner chose to fix
lazy-table planning first and restart every cell on the fixed build.

- llama.cpp's `--lazy-mode auto` turns lazy reads off on any GPU without mmap support
  (integrated CUDA/ROCm/Vulkan, upstream #28160), so on the GB10 Qwen4's 10.7 GiB and Flash
  Next's 26.8 GiB tables loaded into RAM while gezel budgeted them as file-backed.
- Measured on the GB10 (`smoke/lazy-speed-*.jsonl`): `--lazy-mode on` costs Flash Next nothing
  (12.5K-token prefill 760 vs 762 t/s, decode 26.1 vs 26.0) and Qwen4 2% of prefill, and frees
  26.8 / 10.7 GiB. An explicit `on` lazy-reads even with load mode auto→none.
- Fix (`packages/inference`, gguf-metadata.ts `resolveLlamaCppLazyMode` /
  `llamaCppAutoLazyReads`, used by build-provider.ts and local-engine-runtime.ts): on a CUDA
  integrated GPU gezel passes `--lazy-mode on` for a table Auto would lazy-read elsewhere; on
  Vulkan/ROCm integrated GPUs it keeps Auto and budgets the table as resident. Budgeting the
  table as resident alone made Flash Next `capacity_denied` here, which is why the CUDA path
  reads it lazily instead.
- Verified through the daemon: both launch with `--lazy-mode on`, Qwen4 2x838K and Flash Next
  3x64K, plain + tool calls pass, lowest MemAvailable 43 GiB (was 30–37).

## Grading caveat (decided 2026-12-05)

Since `1e89cbf9` (Dec 4, PR #149, `evals/src/craftbooks/adapter.ts`) every `workflow`-mode
craftbook scenario runs with `repairPolicy: 'runtime'`: the first handoff is graded and the
harness sends no sniff-feedback repair turns. The 2026-11-27 Inkling-Qwen round used harness
repair turns, so craftbook results here are stricter and not comparable with it or with the
published scorecard. Comparisons between the five models in this run are fair.

Round 1 shows the effect: craftbook-powerpoint-deck, -week-plan, -codemod-sweep,
-refactor-module and -bug-fix-tdd fail for nearly every model on section-heading checks
(`## Pattern` / `## Sites found`, `## Slide 1`, ...) in the first draft. Qwen 3.8 27B passed four
of them 3/3 last week only after a repair turn named the missing headings. week-plan fails on
`tasks/eval/report.md` never existing, which may be a separate defect.

The owner chose to keep the grading unchanged for this whole run and revisit it afterwards:
whether workflow scenarios should be graded on the first handoff, whether those books'
`test.json` checks grade recipe formatting that an outcome-rendered task is never held to,
and the week-plan path.

## Driver

`run.sh` (copied from the 2026-11-27 Inkling-Qwen run): `verify` runs one tictactoe per model;
`main` runs 3 rounds x 4 suites x 5 models, `--count 1 --count-strict`, `--provider llama-cpp`,
model order rotated per suite and round. Judging (`eval:judge-sweep`, claude-sonnet-5-5) runs per
round in the background. Estimated ~8 h per model per round, so ~5 days in all.

## Power outage and resume (2026-12-08)

The machine lost power at about 12:17 on Dec 8, during round 3's complex-work suite. Qwen4's
cell was complete; MiniCPM5 had finished 7 of 9 scenarios and was partway into
author-gate-script. The harness cannot resume a cell, so `resume.sh` (12:31):

1. moved the partial author-gate-script trial to `interrupted-2026-12-08/` (not graded);
2. ran only author-gate-script and author-fanout into the same cell directory;
3. rebuilt the cell's `summary.json` from all nine scenario summaries
   (`scripts/merge-cell-summary.mjs`, tested against Qwen4's finished cell; the partial run's
   own summary is kept under `resumedAfterInterruption`);
4. handed over to the unchanged `run.sh main`, which skips complete cells, finishes
   complex-work for Flash Next, Qwen 3.8 27B and Inkling, and judges round 3. Re-judging
   rounds 1 and 2 on the way is a no-op (`judge-sweep` keeps existing judgments).

Same build, binaries, catalog copy and model cache as before; the system gezeld service ran
through the earlier boot too.
