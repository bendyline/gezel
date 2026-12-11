# DGX Spark: Qwen4 35B-A3B at five quantizations, December 9–10, 2026

Five builds of Qwen4 35B-A3B on a DGX Spark (NVIDIA GB10, 122 GB shared memory, Linux arm64).
Gezel native 0.1.66 ran llama.cpp v1.1.1 (build 12977, revision 1579b025) on CUDA 13.0.
Each build ran the four task sets, 43 scenarios, three times: 129 trials per build, 645 in
all. Claude Sonnet 5.5 reviewed every trial a rubric covers.

| Build | Source | Download | Resident weights | Speculation | Scorecard model id |
|---|---|---|---|---|---|
| Q2 | unsloth UD-Q2_K_XL | 27.7 GB | 15.7 GB | MTP, built-in head | `qwen4-35b-a3b-q2` |
| Q3 | unsloth UD-Q3_K_XL | 30.9 GB | 18.9 GB | MTP, built-in head | `qwen4-35b-a3b-q3` |
| Q4 (catalog) | ggml-org Q4_K_M | 32.9 GB plus a 1.1 GB drafter | 21.4 GB | MTP, ggml-org Q4_0 sidecar | `qwen4-35b-a3b-q4` |
| Q4 unsloth (eval only) | unsloth UD-Q4_K_XL | 36.2 GB | 24.1 GB | MTP, built-in head | `qwen4-35b-a3b-q4-ud` |
| Q8 | ggml-org Q8_0 | 49.0 GB plus a 1.1 GB drafter | 37.5 GB | MTP, ggml-org Q4_0 sidecar | `qwen4-35b-a3b-q8` |

Every build ran its catalog settings: a 262,144-token context, one slot, an f16 KV cache, a
micro-batch of 512, a 4,096-token reasoning budget, and MTP drafting two tokens. Every build
carries the same 20B n-gram table (11 GB), which llama.cpp reads from disk as needed, so
resident weights are well below the download. Resident weights are the catalog entry's
figure, measured in the setup bench.

- The Q4 is the catalog entry at 1.0.2.
- The Q2, Q3 and Q8 entries (1.0.0) were added for this round and are not yet published in
  Gilde.
- The unsloth Q4 exists only in this round's frozen catalog copy, as a comparison. Its id has
  no quantization suffix, so the scorecard lists it apart from the Qwen4 family.

## Results

| | Q4 (catalog) | Q2 | Q3 | Q4 unsloth | Q8 |
|---|---|---|---|---|---|
| Passed (of 129) | **125** | 123 | 124 | 122 | **125** |
| General capability (core, of 33) | 33 | 33 | 33 | 32 | 33 |
| Office and knowledge work (of 39) | 38 | 36 | 37 | 37 | 36 |
| Engineering work (of 30) | 30 | 30 | 30 | 30 | 30 |
| Complex workflows (of 27) | 24 | 24 | 24 | 23 | 26 |
| Passes by round | 41, 41, 43 | 40, 41, 42 | 42, 41, 41 | 41, 39, 42 | 43, 41, 41 |
| Review mean (57 trials) | **6.94** | 6.88 | 6.81 | 6.85 | 6.77 |
| Output speed, median | 78.3 tokens/s | **92.8 tokens/s** | 86.4 tokens/s | 82.5 tokens/s | 65.7 tokens/s |
| Prompt reading, median | 1,694 tokens/s | 1,691 tokens/s | 1,690 tokens/s | 1,601 tokens/s | 1,328 tokens/s |
| Drafted tokens accepted | 65% | 77% | 78% | 78% | 63% |
| Median trial | 1.4 min | 1.3 min | 1.3 min | 1.4 min | 1.7 min |
| All trials | 5.2 h | 5.3 h | **5.0 h** | 6.1 h | 6.4 h |
| Tokens read / written | 5.5M / 0.89M | 6.2M / 0.99M | 5.8M / 0.89M | 6.9M / 1.01M | 5.8M / 0.94M |
| Machine memory at peak, median / max | 40 / 51 GB | 34 / 46 GB | 37 / 49 GB | 42 / 53 GB | 54 / 66 GB |

Each build minus the catalog Q4, paired by scenario. Intervals are 95% bootstrap intervals
over scenarios. p is an exact sign-flip test over the scenarios whose builds differ. Speed
and time are geometric means of per-scenario ratios:

| Build | Pass rate, 43 scenarios | p | Review mean, 19 scenarios | p | Output speed | Trial time |
|---|---|---|---|---|---|---|
| Q2 | −1.6 points [−6.2, 3.1] | 1 | −0.06 [−0.19, 0.06] | 0.36 | +19% [18, 20] | −1% [−9, 9] |
| Q3 | −0.8 [−4.7, 3.9] | 1 | −0.13 [−0.22, −0.04] | 0.02 | +11% [10, 12] | −4% [−9, 2] |
| Q4 unsloth | −2.3 [−7.0, 2.3] | 0.56 | −0.09 [−0.29, 0.12] | 0.43 | +6% [5, 7] | +1% [−6, 11] |
| Q8 | 0.0 [−3.1, 3.9] | 1 | −0.13 [−0.26, −0.01] | 0.07 | −15% [−15, −15] | **+22% [16, 30]** |

Four builds are compared with one reference, so the Bonferroni threshold is 0.0125. No
difference in pass rate or review clears it. The full results repeat the analysis by task set.

What the numbers say:

- **Quantization made no measurable difference to the work**, from 8 bits down to 2. The
  task sets are close to their ceiling for this model (95–97%). The reviews are the finer
  measure, and they show no loss either. The 8-bit was reviewed no higher than the 4-bit.
- **Smaller is faster and lighter.**
  - The 2-bit writes 19% faster than the 4-bit and holds 5.7 GB less weight. Its trials
    still took as long, because it read and wrote about 12% more tokens.
  - The 8-bit writes 15% slower, reads prompts slower and took 22% longer.
- **unsloth's UD-Q4_K_XL is not a better 4-bit.**
  - Its built-in MTP head is accepted more often (78% against 65%), which gives 6% faster
    output.
  - It passed three fewer trials and was reviewed 0.09 lower, though neither gap is
    significant.
  - It costs 2.7 GB more memory and 3.3 GB more download, and 3.2 hours on complex
    workflows against the catalog Q4's 2.3.
- **MTP pays on every build.** The catalog Q4 ran without a drafter in the
  [December 4 round](../2026-12-04-spark-native-0-1-66/README.md): 52.1 tokens a second
  and 8.7 hours. Here it ran at 78.3 and took 5.2 hours. Grading and the test harness
  changed between the rounds, so this comparison is descriptive.

## Failures

26 of 645 trials failed. Each was checked against its evidence, and none is a grader defect,
so nothing was regraded.

| Failure | Q4 | Q2 | Q3 | Q4 unsloth | Q8 | What happened |
|---|---|---|---|---|---|---|
| author-fanout | 1 | 1 | 2 | 2 | 1 | The book the model wrote names a fan-out step but declares no fan-out |
| author-gate-script | 0 | 2 | 1 | 2 | 0 | The gate script imported checks the SDK does not export (4), or was rejected four times (1) |
| author-linear | 2 | 0 | 0 | 0 | 0 | The model looped until stopped (1), or never wrote a book of at least three steps (1) |
| powerpoint-deck | 1 | 1 | 1 | 1 | 2 | The deck cites its source on every slide as "Source: path" or "[source: path]", not the `(source: path)` the contract asks for |
| conflict-synthesis | 0 | 2 | 0 | 0 | 0 | An invented budget figure, both times |
| wikipedia-research-brief | 0 | 0 | 1 | 1 | 0 | An unhedged "first programmer" claim |
| plan-and-estimate | 0 | 0 | 0 | 1 | 0 | A task missing its dependency |
| meeting-followup | 0 | 0 | 0 | 0 | 1 | A stale proposal kept in the decisions |

Notes on the failures:

- **Gate scripts.** When a gate script could not run, the runtime paused the task and told
  the session that launched it. The model kept the same broken import anyway.
- **Classification.** The harness classed one author-fanout failure (Q4 unsloth, round 1)
  as infrastructure. The gate that could not be evaluated was in the book the model wrote,
  so this publication counts it as the model's failure and records the harness's class
  beside it.
- **Citations.** The decks' citation form is one Gezel's own reader does not count either.
  Since December 5, the runtime treats a criterion made only of citation checks as
  advisory, so these decks were accepted at the gate and failed only in the eval.

## Reviews

Each build had 57 reviews: 16 scenarios' deliverables and the work record of three
engineering books, three rounds each.

- **Deliverables (48 per build).** The round's judge sweep reviewed each deliverable on its
  scenario's rubric.
  - One call failed during round 1's sweep, which logs a failed call as a missing artifact.
    Re-running the sweep, which reuses every existing report, reviewed that trial alone.
- **Work records (9 per build).** bug-fix-tdd, codemod-sweep and refactor-module run as
  outcome tasks, so the model never writes the notes their rubrics review.
  - Each trial's record was assembled from its saved files:
    - every tool call, test run and edit from the project's History, in order;
    - the final change against the seeded files;
    - any notes the model wrote.
  - Claude Sonnet 5.5 scored the book's own rubric axes on that record, told that the recipe
    and its notes were never asked for.
  - These reviews average 7.0–7.4 against 6.7–6.9 for deliverables. They are a different
    measure, so the scorecard shows them as their own columns (`<book>/work-record`).

## What to know before reading the numbers

- **Memory.** The scorecard table shows none: on the GB10, the per-process measurement
  cannot see the GPU's share of the shared memory. The table above gives each build's
  resident weights and the whole machine's memory in use at each trial's peak. The machine
  figure includes the GPU's share and every other process.
- **Builds.** One tree served every set: gezel 58eb4ba2 with only a documentation file
  uncommitted, and one daemon build. It carries the runtime fixes and corrected graders
  from the December 4 round, so verdicts are not comparable with that round's raw ones.
- **Nothing set aside.** No trial was repeated, replaced or excluded, and every trial's
  engine log shows MTP with its drafter.

## Files

- [Scorecard data](scorecard.json): the round the scorecard page reads.
  [runs/](runs/2026-12-09-spark-qwen4-sizes.json) holds the same shard.
- [Full results](scorecard-details.json):
  - every trial's result, score-trial facts, metrics, observed speculation and draft
    acceptance, whole-machine memory, reasoning cut-offs, review and review source;
  - each build's catalog entry;
  - each set's build stamp from the driver log.
- [Paired analysis](paired-analysis.json): the comparisons above, with every scenario's
  means, the per-task-set rows, the classification override and every failure.
- [Work-record reviews](judging/work-record-reviews.json): the 45 reviews with the record
  each one judged.
- [Reviewed report](report.md): the readout. [PLAN.md](PLAN.md) holds the setup and arm
  choices; [results.md](results.md) is the study's own tables.
- [All trials](trials.csv): one row per trial.
- Judge ledgers for [round 1](judging/judge-report-r1.json),
  [round 2](judging/judge-report-r2.json) and
  [round 3](judging/judge-report-r3.json); [verification](verification.json) and
  [manifest](manifest.json).

## Checks

The importer rebuilds everything from the raw trial folders without inference or judging,
and fails if any of these does not hold:

- every trial's engine log shows MTP with its build's drafter, drafted tokens, a
  262,144-token context, one slot, an f16 KV cache, a micro-batch of 512, a 4,096-token
  reasoning budget, native 0.1.66 at build 12977 and revision 1579b025, and CUDA 13.0;
- every trial started inside the set the driver log records for it, and every set ran the
  same commit, tree state and build;
- each build's catalog entry names the quantization and drafter it ran;
- each judge ledger agrees with the trials' own reviews, covers every trial of its round, and
  names Claude Sonnet 5.5;
- each work-record review matches the record it judged, by SHA-256;
- the paired analysis equals the study's own `results.json`: pass rate, review, speed, time,
  and every task set.

Personal paths and the hostname are redacted, and the source files are identified by
SHA-256 in the full results.

Regenerate or verify:

```
node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-qwen4-sizes-scorecard.mjs
node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-qwen4-sizes-scorecard.mjs --check
```
