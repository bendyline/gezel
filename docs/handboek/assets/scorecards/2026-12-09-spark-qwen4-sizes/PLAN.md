# Qwen4 35B-A3B at five quantizations, native 0.1.66 (llama.cpp v1.1.1), DGX Spark

Asked 2026-12-09: a scorecard comparing Qwen4 35B-A3B at different sizes, with an unsloth
UD-Q4_K_XL arm beside the catalog's ggml-org Q4 to see which Q4 is better.

## Arms

| Arm | Catalog id | Source | Download | Resident | Speculation |
|---|---|---|---|---|---|
| Q2 | `qwen4-35b-a3b-q2` 1.0.0 | unsloth UD-Q2_K_XL | 27.7 GB | 14.6 GiB | built-in MTP head, n=2 |
| Q3 | `qwen4-35b-a3b-q3` 1.0.0 | unsloth UD-Q3_K_XL | 30.9 GB | 17.6 GiB | built-in MTP head, n=2 |
| Q4 | `qwen4-35b-a3b-q4` 1.0.2 | ggml-org Q4_K_M (no imatrix) | 32.9 GB | 19.9 GiB | ggml-org MTP sidecar Q4_0, n=2 |
| Q4 unsloth | `qwen4-35b-a3b-q4-ud` 1.0.0 (eval only) | unsloth UD-Q4_K_XL | 36.2 GB | measure | built-in MTP head, n=2 |
| Q8 | `qwen4-35b-a3b-q8` 1.0.0 | ggml-org Q8_0 | 49.0 GB | 34.9 GiB | ggml-org MTP sidecar Q4_0, n=2 |

Every arm runs its catalog defaults. All quants carry the same 20B n-gram table (10,987 MiB,
read lazily from disk), so the arms differ in the transformer weights; ggml-org's Q8_0 keeps the
table at IQ4_NL like its Q4. unsloth's quants share one byte-identical second shard (the table).
Speed and MTP measurements behind the n=2 choice: `../qwen4-quants-2026-12-09/` and
`../mtp-drafters-2026-12-09/`.

## Catalog

`gilde/data`: `../gilde` at 6af06f315 ("fix: Model updates", which carries week-plan 1.0.6,
code-review 1.0.5 and Qwen4 Q4 1.0.2), plus the uncommitted Q2/Q3/Q8 entries and the eval-only
`qwen4-35b-a3b-q4-ud` (recipe in `gilde-recipes/`; not in `../gilde`). Indexes built with gilde's
`npm run fix` before the copy.

## Build

Rebuilt (`pnpm build`) before the run so trial daemons carry the post-scorecard runtime fixes
(consultation deadlock, gate-script guard and notice, craftbook unknown-field refusal). The
harness runs from source and carries the grading fixes (outcome tasks graded on their contract,
runtime-policy seeded reads report-only, author-fanout host, export-generalize routing, stale
no-write deferral, setup text). So results are not comparable with the 2026-12-04 round's raw
verdicts.

## Design

3 rounds x 4 suites (core, productivity, developer, complex-work) x 5 arms, count 1 per cell,
model order rotated by round and suite (`run.sh main`). Claude Sonnet 5.5 judges each round in
the background (`eval:judge-sweep`). Planned comparisons, each paired by scenario: every arm
against the catalog Q4, and the unsloth Q4 against the ggml-org Q4; pass rate, judge mean, and
decode speed/time.

## Control

`touch PAUSE` holds before the next cell. Never edit `run.sh` while it runs; copy it.

## Setup check and start (2026-12-09)

`run.sh verify` (one tictactoe per arm) passed on all five at head 58eb4ba2 ("fix: Scorecard
updates and fixes"; only docs/speculative-decoding.md uncommitted), service dist built 15:21:57,
llama.cpp build 12977, launch stamps native 0.1.66. Each arm ran its intended speculation:
unsloth builds `draft-mtp` with the built-in head, ggml-org builds `draft-mtp` with the
`mtp-Qwen4-35B-A3B-Q4_0.gguf` sidecar, with draft acceptance lines in every trial. The unsloth Q4
measured 22.5 GiB resident (CUDA0 22,724 MiB + host 273 MiB), 1.77x / 1.51x decode with MTP n=2,
88% / 70% accepted. `run.sh main` started 15:57:35, detached (setsid nohup).
