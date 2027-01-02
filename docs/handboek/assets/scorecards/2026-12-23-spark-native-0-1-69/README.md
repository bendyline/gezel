# DGX Spark: seven models on native 0.1.69, December 24–31, 2026

Seven local models on a DGX Spark (NVIDIA GB10, 122 GB shared memory, Linux arm64). Gezel
native 0.1.69 ran llama.cpp v1.2.0 (build 13368, revision 7b923e60) on CUDA 13.0, and ds4
main-2026-12-16 for DeepSeek. Each model ran the four task sets, 43 scenarios, twice: 86
trials per model, 602 in all. Claude Sonnet 5.5 reviewed every deliverable a rubric covers.

| Model | Weights | Engine | Speculation | Context | Scorecard model id |
|---|---|---|---|---|---|
| Qwen 3.8 27B | UD-Q4_K_M | llama.cpp 13368 | DFlash2 drafter | 262,144 | `qwen3.8-27b-q4` |
| Qwen4 35B-A3B | Q4_K_M | llama.cpp 13368 | MTP drafter | 262,144 | `qwen4-35b-a3b-q4` |
| Inkling 2 Mini 26B-A3B | NVFP4, micro-batch 128 | llama.cpp 13368 | DSpark drafter | 262,144 | `inkling2-mini-26b-nvfp4` |
| Muse Glimmer 1.5 30B | Q4_K_S | llama.cpp 13368 | none (its drafter is for Metal) | 262,144 | `muse-glimmer-1.5-30b-q4` |
| Nemotron Cascade 3 30B-A3B | Q4_K_M | llama.cpp 13368 | none | 262,144 | `nemotron-cascade3-30b-q4` |
| Mistral 5 Nano 95B-A7B | MXFP4 | upstream llama.cpp 13683 | none | 262,144 | `mistral-5-nano-95b-a7b-mxfp4` |
| DeepSeek V4.1 Flash 1214 552B | IQ2_XXS/Q2_K | ds4 | none | 131,072 | `deepseek-v4.1-flash-552b-q2` |

Every model ran its catalog settings from one frozen copy of the pinned catalog
(@bendyline/gilde 0.3.26), so every one carries its plain model id.

**Mistral 5 Nano is a preview.** Its architecture reached llama.cpp after native 0.1.69's pin,
so no Gezel release can run it yet on Linux. Its cells ran upstream llama.cpp build 13683
(revision d5805a31, 315 commits past the pin), compiled on this machine with Gezel's own
build scripts and patches, less one patch that only Muse Glimmer needs. Its launch records name native 0.1.69 because that stamp comes from the checkout's
pin; the build number and revision in every trial identify the engine that ran.

## Results

Pass counts include six corrections for grader defects found during the run (see "Grading
corrections" below). The counts as graded live are given beside them.

| | Qwen 3.8 27B | Qwen4 | Inkling 2 Mini | Muse Glimmer 1.5 | Cascade 3 | Mistral 5 Nano | DeepSeek 1214 |
|---|---|---|---|---|---|---|---|
| Passed (of 86) | 84 | **85** | 84 | 83 | 74 | 81 | **85** |
| As graded live | 84 | 85 | 83 | 82 | 72 | 79 | 85 |
| General capability (core, of 22) | 21 | 22 | 21 | 22 | 21 | 22 | 22 |
| Office and knowledge work (of 26) | 26 | 26 | 26 | 26 | 23 | 26 | 26 |
| Engineering work (of 20) | 20 | 20 | 20 | 18 | 18 | 16 | 20 |
| Complex workflows (of 18) | 17 | 17 | 17 | 17 | 12 | 17 | 17 |
| Passes by round | 42, 42 | 42, 43 | 41, 43 | 41, 42 | 35, 39 | 41, 40 | 43, 42 |
| Failures flagged as Gezel bugs | 0 | 1 | 0 | 2 | 3 | 4 | 0 |
| Review mean (reviewed) | 6.96 (38) | 6.79 (38) | 6.77 (38) | 7.00 (38) | 6.28 (36) | 7.00 (37) | **7.23** (38) |
| Output speed, median | 37.1 tokens/s | **81.7 tokens/s** | 55.2 tokens/s | 13.0 tokens/s | 69.7 tokens/s | 35.5 tokens/s | 8.9 tokens/s |
| Prompt reading, median | 882 tokens/s | 1,714 tokens/s | 611 tokens/s | 1,089 tokens/s | 1,877 tokens/s | 1,013 tokens/s | 88 tokens/s |
| Drafted tokens accepted | 57% | 67% | 75% | – | – | – | – |
| Median trial | 2.6 min | **1.2 min** | 2.2 min | 5.4 min | 3.0 min | 3.2 min | 14.7 min |
| All trials | 13.0 h | **3.8 h** | 7.0 h | 15.9 h | 10.2 h | 8.5 h | 48.6 h |
| Tokens read / written | 11.6M / 0.90M | 3.2M / 0.70M | 4.7M / 0.67M | 3.5M / 0.65M | 4.3M / 1.91M | 3.2M / 0.78M | 5.9M / 1.11M |

Each model minus Qwen 3.8 27B, paired by scenario, with a 95% bootstrap interval over
scenarios and an exact sign-flip p over the scenarios whose models differ:

| Model | Pass rate, 43 scenarios | p | As graded live | Review mean, 19 scenarios | p |
|---|---|---|---|---|---|
| Qwen4 35B-A3B | +1.2 points [−2.3, 4.7] | 1.00 | +1.2 | −0.17 [−0.43, 0.07] | 0.23 |
| Inkling 2 Mini | 0.0 [−4.7, 4.7] | 1.00 | −1.2 | −0.19 [−0.40, 0.01] | 0.10 |
| Muse Glimmer 1.5 | −1.2 [−8.1, 4.7] | 1.00 | −2.3 | +0.04 [−0.14, 0.22] | 0.71 |
| Nemotron Cascade 3 | **−11.6 [−19.8, −4.7]** | 0.011 | −14.0 | **−0.66 [−0.99, −0.36]** | <0.001 |
| Mistral 5 Nano | −3.5 [−10.5, 2.3] | 0.53 | −5.8 | +0.07 [−0.18, 0.29] | 0.60 |
| DeepSeek V4.1 Flash 1214 | +1.2 [−2.3, 4.7] | 1.00 | +1.2 | +0.26 [−0.05, 0.54] | 0.11 |

Six models are compared with one reference, so the Bonferroni threshold is 0.0083. Only
Cascade's review difference clears it; its pass-rate difference (p = 0.011) sits just above.
The full results repeat the analysis on the raw verdicts and by task set.

What the numbers say:

- **Six of the seven cannot be told apart on pass rate.** Only Nemotron Cascade 3 falls
  clearly behind, on both pass rate and review.
- **Qwen4 35B-A3B** matched the best pass rate in 3.8 hours, under a third of Qwen 3.8 27B's
  time and under a tenth of DeepSeek's, at 82 tokens a second with its MTP drafter.
- **DeepSeek V4.1 Flash 1214** wrote the best-reviewed work (7.23; +0.26 against Qwen 3.8 27B,
  p = 0.11), highest on three of the four task sets. At 9 tokens a second it took 48.6 hours.
- **Muse Glimmer 1.5** and **Mistral 5 Nano** came next on review (7.00 each). Muse ran without
  a drafter on CUDA, at 13 tokens a second. Four of Mistral's five failures were Gezel bugs,
  since fixed.

Against the December 4 round ([2026-12-04-spark-native-0-1-66](../2026-12-04-spark-native-0-1-66/README.md),
native 0.1.66, three rounds) and the December 9 sizes round
([2026-12-09-spark-qwen4-sizes](../2026-12-09-spark-qwen4-sizes/README.md)), the three models
they share did not move. Paired by scenario: Qwen 3.8 27B −0.8 points [−4.7, 3.1], Qwen4 +2.7
[0.0, 6.6] (and +1.9 [−2.3, 6.6] against the sizes round), Inkling +3.1 [−0.4, 7.4]. Reviews
are compared on the 16 artifact rubrics both rounds share, because this round reviews the
three code-change books on their work record; none moved (p ≥ 0.24). Qwen4 decodes 58% faster
than on December 4, when its entry had no MTP drafter. Engine, harness and grading all changed
between the rounds, so this is descriptive only.

## Grading corrections

Six failed trials were re-judged from their own saved files after a grader defect was found,
with nothing rerun, and corrected only when nothing else was left failing. All six went from
fail to pass. The raw verdict and the rule are kept on each trial.

| Correction | What was wrong | Trials |
|---|---|---|
| Labeled citations | A deck citing "Source: source/brief.md" was not counted, though the runtime already treats the check as advisory. The citation reader now accepts the label. | Inkling r1, Muse r2 |
| A floor above the contract | The test floored the report at 1,000 bytes, copying the recipe's step gate; the outcome contract the task ran under asks for 500. The report was 977 bytes. | Mistral r1 |
| The seeded task | edit-midtask judged the newest task from the book, not the seeded task the kickoff names, which finished with every check met. | Cascade r1 |
| Questions are not claims | The owner check read the open question "Who owns the launch event and contractor workstreams?" as a claim. | Mistral r2 |
| Meeting wording | The stale-plan guard flagged "at risk vs. original September 7 plan." under Risks, and the action check did not accept "Migrate dry-run completed". | Cascade r2 |

## Flagged failures

Seventeen failures stand but carry a flag, because something other than the model shaped
them. Ten are **Gezel bugs**, each fixed in source during or after the run:

- `write_task_note` declared the task step after the note's text. Under llama.cpp's tool
  grammar, which writes arguments in declared order, Mistral's calls lost the text (three
  trials). The step is now declared first.
- The repair clamp removed the artifact-drawer tools the repair message told the gezel to use,
  so a correct report was rewritten into the workspace instead (Muse twice, Mistral once).
- An undeclared `{{workPath}}` in a gate was left unfilled, so the step could never pass
  (Cascade twice). It now means the task's folder.
- Turns that ended empty when llama-server closed the reasoning at its budget had no retry
  (Cascade). They now retry with thinking off.
- A gate script's list of problems faulted the runtime, which wanted one string (Qwen4). The
  runtime now joins the lines.

The other seven are **harness** problems: three where the repair feedback pointed at the wrong
section or file (Qwen 3.8 27B, Cascade twice), three where its messages reached a gezel that
could not act on them or arrived out of date (Qwen 3.8 27B, Cascade, DeepSeek), and one where
the setup created two gezels of one name (Inkling). Each flag's note is on its trial.

## What to know before reading the numbers

- **Two rounds.** The plan was three; we stopped after two. Each scenario's pass rate per
  model is 0, ½ or 1, and intervals are wider than in the three-round rounds.
- **DeepSeek's time.** The harness stretches a model's time limits by its measured decode
  rate, so DeepSeek's trials were not cut short. No trial in the round ended on a time limit.
- **Builds.** One daemon build served every cell (gezel e0129087d, built December 23). Runtime
  fixes found during the run were made in source only. The harness runs from source, and five
  harness fixes went in during the run: the deep-security-review oracle reads the artifacts
  drawer, the edit-midtask kickoff names its task and its grader judges the seeded task, the
  re-engage nudge goes to the Meester's own project, author-fanout's repair messages go to the
  author, and edit-midtask's setup makes one author. Each cell's tree is recorded.
- **Shutdown.** The machine shut down cleanly on December 25 during DeepSeek's round-1
  complex-workflow cell and was off until December 28. The cell was run again from the start.
  Its two trials from before the shutdown (one finished, one cut off) are listed under
  `shutdownTrials`, not scored.
- **One review missing.** Mistral's round-2 A/B test readout passed all 19 checks, but the
  judge sweep recorded no review. The sweep books a failed judge call as a missing artifact,
  and the readout is where every other model's is, so the review is counted as excluded.
- **A verify pass** (one tictactoe per model) ran before round 1 and is not scored.
- **Memory.** The scorecard table shows none: the GB10 shares its memory with the GPU in a way
  the per-process measurement cannot see. The full results record the whole machine's memory
  in use at each trial's peak, which includes the GPU's share and every other process. The
  medians are 29 GB (Muse), 35 GB (Cascade), 40 GB (Qwen4, Inkling), 46 GB (Qwen 3.8 27B),
  66 GB (Mistral) and 94 GB (DeepSeek).

## Files

- [Scorecard data](scorecard.json): the round the scorecard page reads.
  [runs/](runs/2026-12-23-spark-native-0-1-69.json) holds the same shard.
- [Full results](scorecard-details.json): every trial's result, corrected and raw verdict,
  flag, score-trial facts, metrics, observed speculation, whole-machine memory, reasoning
  cut-offs, judge report and review selection; each cell's build stamp from the driver log;
  and the two unscored trials from before the shutdown.
- [Paired analysis](paired-analysis.json): the comparisons above with every scenario's means,
  the same on the raw verdicts, the comparison with the earlier rounds, the corrections, the
  flags and every failure.
- [Corrections](corrections.json): the regrade ledger, with each corrected trial's raw
  failures, the rule applied and what remained, and the flagged trials.
- [Reviewed report](report.md): the readout. [PLAN.md](PLAN.md) holds the setup and the
  round's running log, including every failure investigated; [results.md](results.md) is the
  study's own tables.
- [All trials](trials.csv): one row per trial, including the build it ran.
- Judge ledgers for [round 1](judging/judge-report-r1.json) and
  [round 2](judging/judge-report-r2.json), the
  [work-record reviews](judging/work-record-reviews.json) with their records,
  [verification](verification.json) and [manifest](manifest.json).

## Checks

The importer rebuilds everything from the raw trial folders without inference or judging,
applies the recorded corrections, and fails if any of these does not hold:

- every llama.cpp trial's engine log shows its model's catalog speculation and drafter, a
  262,144-token context, an f16 KV cache, its micro-batch and reasoning budget, one slot and
  CUDA 13.0, on build 13368 at revision 7b923e60 (Mistral: build 13683 at d5805a31);
- every DeepSeek trial ran on ds4 with a 131,072-token context on CUDA, and no llama.cpp
  launch served it;
- every drafted trial drafted tokens;
- every trial started inside the cell the driver log records for it, and each cell's commit
  and daemon build match the provenance above;
- each judge ledger agrees with the trials' own judge reports, covers every trial of its
  round, and names Claude Sonnet 5.5, and every work-record review matches its record;
- every correction comes from the regrade ledger, names a trial that failed live, and leaves
  nothing failing, and every flag names a trial that failed;
- the paired analysis, and the comparison with the earlier rounds' published verdicts, equal
  the study's own `results.json`.

Personal paths and the hostname are redacted, and the source files are identified by SHA-256
in the full results.

Regenerate or verify:

```
node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-native-0169-scorecard.mjs
node scripts/run-with-dependency-lease.mjs --direct-node scripts/import-spark-native-0169-scorecard.mjs --check
```
