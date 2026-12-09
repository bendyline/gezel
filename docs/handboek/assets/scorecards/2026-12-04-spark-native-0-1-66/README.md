# DGX Spark: five models on native 0.1.66, December 4–9, 2026

Five local models on a DGX Spark (NVIDIA GB10, 122 GB shared memory, Linux arm64).
Gezel native 0.1.66 ran llama.cpp v1.1.1 (build 12977, revision 1579b025) on CUDA 13.0.
Each model ran the four task sets, 43 scenarios, three times: 129 trials per model,
645 in all. Claude Sonnet 5.5 reviewed every artifact a rubric covers.

| Model | Weights | Speculation | Context | Scorecard model id |
|---|---|---|---|---|
| Qwen 3.8 27B | UD-Q4_K_M | DFlash2 drafter | 262,144 | `qwen3.8-27b-q4` |
| Qwen4 35B-A3B | Q4_K_M | none (MTP drafter published, not in the entry) | 1,048,576 | `qwen4-35b-a3b-q4` |
| Inkling 2 Mini | NVFP4, micro-batch 128 | DSpark drafter | 262,144 | `inkling2-mini-26b-nvfp4` |
| Qwen 3.8 Flash Next 180B-A6B | UD-IQ4_XS | none (MTP drafter published, not in the entry) | 65,536 | `qwen3.8-flash-next-iq4` |
| MiniCPM5 15B-A2.5B | Q4_K_M | none | 524,288 | `minicpm5-15b-a2.5b-q4` |

Every model ran its catalog settings for CUDA, so every one carries its plain model id.
Qwen4 and Flash Next both have an MTP drafter published as a separate file (ggml-org's
`mtp-Qwen4-35B-A3B-*.gguf`, unsloth's `MTP/mtp-Qwen3.8-Flash-Next-*.gguf`), but their catalog
entries do not use one, so both ran without speculation and their speeds are without it.
One catalog copy served all five: Gilde at 26181e0d8, with the Qwen4 entry rebuilt from a
corrected recipe (the committed entry names files that do not exist) and MiniCPM5's
placeholder version floor removed.

## Results

Pass counts are corrected for four grader defects found after the round, applied to each
trial's own saved files with nothing rerun or re-judged (see "Grading corrections" below).
The counts as graded live are given beside them.

| | Qwen 3.8 27B | Qwen4 35B-A3B | Inkling 2 Mini | Flash Next | MiniCPM5 |
|---|---|---|---|---|---|
| Passed (of 129) | **127** | 124 | 122 | 116 | 110 |
| As graded live | 111 | 108 | 104 | 101 | 92 |
| General capability (core, of 33) | 33 | 33 | 31 | 33 | 27 |
| Office and knowledge work (of 39) | 38 | 39 | 39 | 33 | 31 |
| Engineering work (of 30) | 30 | 29 | 30 | 28 | 30 |
| Complex workflows (of 27) | 26 | 23 | 22 | 22 | 22 |
| Passes by round | 42, 42, 43 | 41, 40, 43 | 42, 39, 41 | 39, 40, 37 | 37, 36, 37 |
| Review mean (artifacts) | 6.58 (57) | 6.60 (57) | 6.35 (56) | **7.18** (57) | 5.77 (56) |
| Output speed, median | 37.1 tokens/s | 52.1 tokens/s | 52.5 tokens/s | 29.3 tokens/s | 84.4 tokens/s |
| Prompt reading, median | 842 tokens/s | 1,868 tokens/s | 608 tokens/s | 743 tokens/s | 2,888 tokens/s |
| Drafted tokens accepted | 57% | – | 76% | – | – |
| Median trial | 3.8 min | 2.3 min | 3.0 min | 9.6 min | 1.8 min |
| All trials | 23.2 h | 8.7 h | 15.4 h | 43.0 h | 11.8 h |
| Tokens read / written | 20.3M / 1.65M | 7.1M / 1.15M | 11.7M / 1.27M | 14.1M / 3.58M | 8.6M / 2.19M |

Each model minus Qwen 3.8 27B, paired by scenario, with a 95% bootstrap interval over
scenarios and an exact sign-flip p over the scenarios whose models differ:

| Model | Pass rate, 43 scenarios | p | As graded live | Review mean, 19 scenarios | p |
|---|---|---|---|---|---|
| Qwen4 35B-A3B | −2.3 points [−7.8, 2.3] | 0.56 | −2.3 | +0.02 [−0.21, 0.24] | 0.89 |
| Inkling 2 Mini | −3.9 [−8.5, 0.0] | 0.19 | −5.4 | −0.26 [−0.51, −0.04] | 0.04 |
| Qwen 3.8 Flash Next | −8.5 [−15.5, −2.3] | 0.02 | −7.8 | **+0.59 [0.35, 0.84]** | <0.001 |
| MiniCPM5 | **−13.2 [−21.7, −5.4]** | 0.002 | −14.7 | **−0.83 [−1.12, −0.56]** | <0.001 |

Four models are compared with one reference, so a p near 0.04 is weak evidence. At a
Bonferroni threshold of 0.0125, only MiniCPM5's pass rate and the Flash Next and MiniCPM5
review differences clear it. The full results repeat the analysis on the raw verdicts and by
task set.

What the numbers say:

- **Qwen 3.8 27B** is still the most dependable model here: two failures in 129.
- **Qwen4 35B-A3B** cannot be told apart from it on pass rate or review, and finished in
  8.7 hours against 23.2. It falls behind on authoring craftbooks that fan out or carry a
  gate script, and its games were reviewed lower (5.78 against 6.44).
- **Qwen 3.8 Flash Next** was reviewed highest on every task set, and higher than Qwen 3.8
  27B on engineering work by 0.86 (p = 0.03). But it finished less, especially in office
  work and craftbook export, and it was the slowest: 29 tokens a second, 43 hours in all.
- **Inkling 2 Mini** sits between them. As in November, it was reviewed lower on
  engineering work (−0.60, p = 0.03).
- **MiniCPM5** is the fastest and lightest, and last on both measures. It failed
  failing-tests-spec, constrained-comms and author-fanout in every round.

Against the November round ([2026-11-27-spark-inkling-qwen](../2026-11-27-spark-inkling-qwen/README.md),
llama.cpp v1.1.0), the two models both rounds ran agree: over all 43 scenarios Qwen 3.8 27B
is +2.3 points [−0.8, 5.4] and Inkling +4.7 [0.0, 9.3], with no change in review. Inkling now
writes 21% faster (53.0 against 43.9 tokens a second) and reads prompts 43% faster. Engine,
framework and grading all changed between the rounds, so this is descriptive only.

## Grading corrections

An investigation after the round found four grader defects. Each was fixed in the test
harness or in Gilde, then applied to this round: every failed trial's saved files were
re-judged by the corrected checks, and a trial was corrected only when nothing was left
failing. 83 verdicts changed, all from fail to pass, and the raw verdict and the rule are kept
on each trial.

| Correction | What was wrong | Regraded | Now pass |
|---|---|---|---|
| Outcome tasks judged on their contract | On this machine, books with a contract run as outcome tasks that do not show the recipe, yet the test checked the recipe's section headings, verdict line, outline format, task notes and tool calls. Affected powerpoint-deck, codemod-sweep, refactor-module and bug-fix-tdd. | 61 | 58 |
| week-plan's report read from the artifacts drawer | The test looked for the report in the workspace; every model wrote it where the book says. Corrected in week-plan 1.0.6. | 15 | 15 |
| Unread seeded inputs reported, not judged | code-review failed when a brief that only repeats the request was not opened. | 7 | 7 |
| author-fanout counts the run that fanned out | The grader counted an earlier run of the book without a fan-out. | 3 | 3 |

The checks that remain still require the real deliverables: the delivered PowerPoint deck,
the code oracles and a finished task. The three regraded trials that still fail are genuine
(a wrong statistic, a failed code oracle, and a task that never finished).

## What to know before reading the numbers

- **Failures a fix would have changed but a regrade cannot.** Two kinds changed what ran, so
  they stand. export-generalize's first check message went to the Meester, who started a
  second task that competed for the engine (in Flash Next's round 3 it overwrote the graded
  output). One Flash Next refactor-module stalled on a deadlock in Gezel's crew consultations.
  Both are fixed for future rounds.
- **Speed-sensitive failures.** Three, all Flash Next's. spreadsheet-model reached its
  60-minute limit twice, each time stuck at 5 of 6 checks for its last 26 and 43 minutes
  while the task's own gate kept refusing the result. In deep-security-review (round 3), a
  time-triggered stop cut off a model turn 243 seconds old. They count as failures. Leaving
  them out, which favors Flash Next, its pass-rate difference is −6.2 points [−12.4, −0.8].
- **Power outage.** The machine lost power during MiniCPM5's round-3 complex workflows.
  Seven of the nine scenarios had finished. The trial in progress has no result and is
  listed under `interrupted`, unscored. The harness cannot resume a set, so the two
  unfinished scenarios were run on their own, and the set's summary was rebuilt from all
  nine. No finished trial was run again.
- **Builds.** One daemon build served every set. Round 1's core sets for four models ran
  the test harness at gezel 02049428 with two fixes not yet committed, and every later set
  ran f96a4c40, where they are. The other harness changes between the two only add a
  memory benchmark no scorecard scenario uses.
- **First attempt.** A first attempt at round 1 (34 trials) ran on the build before a
  memory-planning fix and was stopped so every set would run the fixed build. It is listed
  under `supersededFirstAttempt`, unscored.
- **Native stamp.** Engine launch records read native 0.1.65 because the repository pin
  compiled into the build had not moved. The binaries were 0.1.66's, which every trial's
  build number and upstream revision confirm.
- **Memory.** The scorecard table shows none: the GB10 shares its memory with the GPU in a
  way the per-process measurement cannot see. The full results record the whole machine's
  memory in use at each trial's peak. That figure includes the GPU's share and every other
  process. The medians are 33 GB (MiniCPM5), 41 GB (Inkling), 49 GB (Qwen 3.8 27B),
  59 GB (Qwen4) and 77 GB (Flash Next).

## Files

- [Scorecard data](scorecard.json): the round the scorecard page reads.
  [runs/](runs/2026-12-04-spark-native-0-1-66.json) holds the same shard.
- [Full results](scorecard-details.json): every trial's result, score-trial facts,
  metrics, observed speculation, whole-machine memory, reasoning cut-offs, judge report
  and review selection; each set's build stamp from the driver log; the outage resume; and
  the unscored first-attempt and interrupted trials.
- [Paired analysis](paired-analysis.json): the comparisons above with every scenario's
  means, the same on the raw verdicts and without the five books, the November comparison,
  the grader corrections, and every failure.
- [Corrections](corrections.json): the re-grade ledger, one entry per regraded trial with
  its raw failures, the rule applied and what remained.
- [Reviewed report](report.md): the readout. [PLAN.md](PLAN.md) holds the setup, the
  memory-planning fix and restart, the grading decision and the outage notes;
  [results.md](results.md) is the study's own tables.
- [All trials](trials.csv): one row per trial, including the build it ran.
- Judge ledgers for [round 1](judging/judge-report-r1.json),
  [round 2](judging/judge-report-r2.json) and
  [round 3](judging/judge-report-r3.json); [verification](verification.json) and
  [manifest](manifest.json).

## Checks

The importer rebuilds everything from the raw trial folders without inference or judging,
applies the recorded corrections, and fails if any of these does not hold:

- every trial's engine log shows its model's catalog speculation and drafter, context,
  micro-batch and reasoning budget, one slot, native build 12977 at revision 1579b025 and
  CUDA 13.0;
- every trial started inside the set the driver log records for it, and the two resumed
  scenarios inside the resume;
- each set's commit, tree state and build time match the provenance above;
- each judge ledger agrees with the trials' own judge reports, covers every trial of its
  round, and names Claude Sonnet 5.5;
- every correction comes from the re-grade ledger, names a trial that failed live, and
  leaves nothing failing;
- the paired analysis equals the study's own `results.json`, corrected and raw, including
  the November comparison.

Personal paths and the hostname are redacted, and the source files are identified by
SHA-256 in the full results.

Regenerate or verify:

```
node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-native-0166-scorecard.mjs
node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-native-0166-scorecard.mjs --check
```
