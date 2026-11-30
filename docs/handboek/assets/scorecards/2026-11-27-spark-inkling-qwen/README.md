# DGX Spark: Inkling 2 Mini against Qwen 3.8 27B, November 27–29, 2026

A comparison of Thinking Machines Lab's Inkling 2 Mini with Qwen 3.8 27B on
a DGX Spark (NVIDIA GB10, 122 GB shared memory, Linux arm64). Gezel native
0.1.65 ran llama.cpp v1.1.0 (build 12774, revision 17152752) on CUDA 13.0.
Both models ran the four task sets, 43 scenarios, three times each: 258
trials. Claude Sonnet 5.5 reviewed every artifact a rubric covers.

| Model | Weights | Speculation | Scorecard model id |
|---|---|---|---|
| Qwen 3.8 27B Q4 | UD-Q4_K_M | DFlash2 drafter, catalog default on CUDA | `qwen3.8-27b-q4` |
| Inkling 2 Mini | NVFP4 (ggml-org), vision projector Q8_0 | DSpark drafter, catalog default on CUDA | `inkling2-mini-26b-nvfp4` |

Both models ran their catalog settings, so both carry their plain model id.
One catalog copy served both: Gilde 0.3.14's data, whose Qwen entry is the
one that ships, plus the Inkling 2 Mini entry, which was not yet published.

## Results

| | Inkling 2 Mini | Qwen 3.8 27B |
|---|---|---|
| Passed | 116 of 129 | 124 of 129 |
| General capability (core) | 33 of 33 | 32 of 33 |
| Office and knowledge work | 37 of 39 | 37 of 39 |
| Engineering work | 28 of 30 | 29 of 30 |
| Complex workflows | 18 of 27 | 26 of 27 |
| Passes by round | 41, 38, 37 | 42, 41, 41 |
| Review mean (57 artifacts each) | 6.41 | 6.61 |
| Output speed, median | 43.7 tokens/s | 37.0 tokens/s |
| Prompt reading, median | 421 tokens/s | 832 tokens/s |
| Drafted tokens accepted | 75% | 58% |
| Median trial | 4.2 min | 3.4 min |
| All trials | 22.9 h | 24.0 h |

Paired by scenario, Inkling minus Qwen, with a 95% bootstrap interval over
scenarios and an exact sign-flip p over the scenarios whose models differ:

| Scope | Pass rate | p | Review mean | p |
|---|---|---|---|---|
| All 43 scenarios | −6.2 points [−13.2, 0.8] | 0.14 | −0.21 [−0.49, 0.07], 19 scenarios | 0.18 |
| Core | +3.0 [0.0, 9.1] | 1 | +0.63 [0.53, 0.77], 3 | 0.25 |
| Office and knowledge work | 0.0 [−10.3, 12.8] | 1 | −0.13 [−0.35, 0.12], 9 | 0.35 |
| Engineering work | −3.3 [−10.0, 0.0] | 1 | −0.88 [−1.16, −0.58], 6 | 0.03 |
| Complex workflows | −29.6 [−48.1, −11.1] | 0.06 | +0.53, 1 | 1 |

The plan fixed two endpoints, pass rate and review mean over all scenarios,
and neither difference is significant. By task set, Inkling fell behind on
complex workflows: all five scenarios that differed favored Qwen, which is
the smallest p five scenarios can reach. All six reviewed engineering
scenarios scored lower for Inkling. Inkling was reviewed higher on the three
games. Each failure was the model looping (rewriting without progress,
leaving its task paused) or stalling, never a crash: Inkling 9 stuck, 3
stalled and 1 timeout; Qwen 5 stuck.

Inkling decodes faster, but reads prompts at half Qwen's speed. On the three
task sets other than complex workflows it took 11.2 hours to Qwen's 8.6. Its
total is lower only because Qwen spent hours finishing complex workflows
that Inkling gave up on (15.4 hours against 11.7).

Against Qwen's DFlash2 arm in the
[November round](../2026-11-13-spark-speculative-decoding/README.md)
(llama.cpp v0.9.0, gezel 9e5fd58f), Qwen's pass rate moved +0.8 points
[−3.1, 5.4] and its review mean +0.02 [−0.15, 0.21]: no change in quality.
Engine and framework both changed, so this is descriptive only.

## What to know before reading the numbers

- **Micro-batch.** Every llama.cpp launch used a micro-batch (`--ubatch-size`)
  of 512, set by the test harness's device-safety guard. That setting
  outranks a model's own. It is what Qwen gets by default, but it raised
  Inkling's catalog value of 128, which reserves an attention compute
  buffer about four times as large on this engine. Prompt reading barely
  depends on it (454 against 428 tokens a second at 256K context in the
  onboarding measurements). The guard is now a cap, so later rounds run
  Inkling at 128.
- **Builds.** Every cell ran one build except round 1's first five. Qwen's
  round-1 core and office cells ran gezel f3e73d23 with the uncommitted
  looped-KV pricing change. Next came a fix to how Inkling reasons on turns
  that must make a single tool call. It changes only Inkling's code paths.
  Qwen's round-1 engineering cell and Inkling's round-1 engineering and
  complex-workflow cells ran that uncommitted tree, committed unchanged as
  f6fe5ac2. Every later cell ran f6fe5ac2 without a rebuild.
- **Replaced cells.** Inkling's first round-1 core and office runs (24
  trials, 21 passed) ran before that fix. They were re-run on f6fe5ac2 after
  round 3 so every Inkling trial ran the same code. The first runs are
  listed in the full results under `supersededPreFix` and are not scored.
  No other trial was repeated, replaced, set aside or rescored.
- **Native stamp.** Engine launch records read native 0.1.63 because the
  repository's pin had not moved off it: 0.1.65 was still a draft release.
  The binaries were 0.1.65's, which every trial's build number and upstream
  revision confirm.
- **Speed-sensitive failures.** Four failures came from time-based stops
  that cut off a model turn still running: three for Inkling (codemod-sweep
  round 2, spreadsheet-model and bug-fix-tdd round 3) and one for Qwen
  (bug-fix-tdd round 1). They count as failures. Leaving them out, which
  favors Inkling, the pass-rate difference is −4.7 points [−11.6, 1.6].
  Inkling's spreadsheet-model timeout was not a speed problem: for its last
  20 minutes it only read and searched, with the spreadsheet unchanged.
- **Memory.** Not shown. The GB10 shares its memory with the GPU in a way
  the measurement cannot see.

## Files

- [Scorecard data](scorecard.json): the round the scorecard page reads.
  [runs/](runs/2026-11-27-spark-inkling-qwen.json) holds the same shard.
- [Full results](scorecard-details.json): every trial's result, score-trial
  facts, metrics, observed speculation, reasoning cut-offs, judge report and
  review selection, each cell's build stamp from both driver logs, and the
  replaced pre-fix trials.
- [Paired analysis](paired-analysis.json): the comparisons above with every
  scenario's means, the November comparison, and every failure.
- [Reviewed report](report.md): the readout. [PLAN.md](PLAN.md) holds the
  endpoints written before the first trial, the mid-run deviation and the
  round notes; [results.md](results.md) is the study's own table.
- [Inkling onboarding](inkling-tuning.md): how the catalog entry was built
  and tuned, the memory findings, and the reasoning fix.
- [All trials](trials.csv): one row per trial, including the build it ran.
- Judge ledgers for [round 1](judging/judge-report-r1.json),
  [round 2](judging/judge-report-r2.json) and
  [round 3](judging/judge-report-r3.json); [verification](verification.json)
  and [manifest](manifest.json).

## Checks

The importer rebuilds everything from the raw trial folders without
inference, judging or rescoring, and fails if any of these does not hold:

- every trial's engine log shows its model's drafter, native build 12774 at
  revision 17152752, CUDA 13.0, one slot, 262,144 tokens of context and a
  micro-batch of 512;
- every trial started inside the cell the driver log records for it, and each
  cell's commit, tree state and build time match the provenance above;
- each judge ledger agrees with the trials' own judge reports, and covers
  every trial of its round;
- the paired analysis equals the study's own `results.json`, including the
  November comparison.

Personal paths and the hostname are redacted, and the source files are
identified by SHA-256 in the full results.

Regenerate or verify:

```
node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-inkling-qwen-scorecard.mjs
node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-inkling-qwen-scorecard.mjs --check
```
