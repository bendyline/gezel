# Seven local models on a DGX Spark, native 0.1.69: readout

December 24–31, 2026. Seven models ran the four scorecard task sets (43 scenarios) twice on
a DGX Spark (NVIDIA GB10, 122 GB shared memory, Linux arm64): 602 trials. Each ran its catalog
settings. Claude Sonnet 5.5 reviewed every deliverable a rubric covers. The plan was three
rounds; we stopped after two, so intervals are wider than in the three-round rounds.

## The models

| Model | Weights | Engine | Speculation | Context |
|---|---|---|---|---|
| Qwen 3.8 27B | UD-Q4_K_M, 16.5 GB | llama.cpp build 13368 | DFlash2 drafter | 262,144 |
| Qwen4 35B-A3B | Q4_K_M, 32.9 GB (about 20 GB resident) | llama.cpp build 13368 | MTP drafter | 262,144 |
| Inkling 2 Mini 26B-A3B | NVFP4, 17.6 GB | llama.cpp build 13368 | DSpark drafter | 262,144 |
| Muse Glimmer 1.5 30B | Q4_K_S, 15.7 GB | llama.cpp build 13368 | none (the entry's drafter is for Metal) | 262,144 |
| Nemotron Cascade 3 30B-A3B | Q4_K_M, 24.7 GB | llama.cpp build 13368 | none | 262,144 |
| Mistral 5 Nano 95B-A7B | MXFP4, 53.4 GB | upstream llama.cpp build 13683 | none | 262,144 |
| DeepSeek V4.1 Flash 1214 552B | IQ2_XXS/Q2_K, 366 GB (82 GB resident, experts streamed from SSD) | ds4 main-2026-12-16 | none | 131,072 |

Native 0.1.69's engines are byte-identical to 0.1.68's: llama.cpp v1.2.0 (build 13368) and ds4
main-2026-12-16. Mistral 5 Nano's architecture reached llama.cpp on December 17, after that pin,
so its cells ran an upstream build compiled on this machine. Its results are a preview of what
the next native release should deliver, not of anything a Gezel install runs today.

## Results

Verdicts include six grader corrections (below). The counts as graded live are in brackets.

| | Qwen 3.8 27B | Qwen4 | Inkling 2 Mini | Muse Glimmer 1.5 | Cascade 3 | Mistral 5 Nano | DeepSeek 1214 |
|---|---|---|---|---|---|---|---|
| Passed (of 86) | 84 | **85** | 84 [83] | 83 [82] | 74 [72] | 81 [79] | **85** |
| General capability (of 22) | 21 | 22 | 21 | 22 | 21 | 22 | 22 |
| Office and knowledge work (of 26) | 26 | 26 | 26 | 26 | 23 | 26 | 26 |
| Engineering work (of 20) | 20 | 20 | 20 | 18 | 18 | 16 | 20 |
| Complex workflows (of 18) | 17 | 17 | 17 | 17 | 12 | 17 | 17 |
| Failures a Gezel bug caused | 0 | 1 | 0 | 2 | 3 | 4 | 0 |
| Review mean (reviewed) | 6.96 (38) | 6.79 (38) | 6.77 (38) | 7.00 (38) | 6.28 (36) | 7.00 (37) | **7.23** (38) |
| Output speed, median | 37.1 t/s | **81.7 t/s** | 55.2 t/s | 13.0 t/s | 69.7 t/s | 35.5 t/s | 8.9 t/s |
| Prompt reading, median | 882 t/s | 1,714 t/s | 611 t/s | 1,089 t/s | 1,877 t/s | 1,013 t/s | 88 t/s |
| Drafted tokens accepted | 57% | 67% | 75% | – | – | – | – |
| Median trial | 2.6 min | **1.2 min** | 2.2 min | 5.4 min | 3.0 min | 3.2 min | 14.7 min |
| All trials | 13.0 h | **3.8 h** | 7.0 h | 15.9 h | 10.2 h | 8.5 h | 48.6 h |
| Machine memory at peak, median / max | 46 / 64 GB | 40 / 55 GB | 40 / 56 GB | 29 / 41 GB | 35 / 40 GB | 66 / 76 GB | 94 / 104 GB |

Each model minus Qwen 3.8 27B, paired by scenario, with a 95% bootstrap interval over scenarios
and an exact sign-flip p:

| Model | Pass rate, 43 scenarios | p | Review, 19 scenarios | p | Output speed | Trial time |
|---|---|---|---|---|---|---|
| Qwen4 35B-A3B | +1.2 points [−2.3, 4.7] | 1.00 | −0.17 [−0.43, 0.07] | 0.23 | 2.19× | 0.45× |
| Inkling 2 Mini | 0.0 [−4.7, 4.7] | 1.00 | −0.19 [−0.40, 0.01] | 0.10 | 1.47× | 0.83× |
| Muse Glimmer 1.5 | −1.2 [−8.1, 4.7] | 1.00 | +0.04 [−0.14, 0.22] | 0.71 | 0.35× | 1.79× |
| Nemotron Cascade 3 | **−11.6 [−19.8, −4.7]** | 0.011 | **−0.66 [−0.99, −0.36]** | <0.001 | 1.83× | 1.05× |
| Mistral 5 Nano | −3.5 [−10.5, 2.3] | 0.53 | +0.07 [−0.18, 0.29] | 0.60 | 0.94× | 1.15× |
| DeepSeek V4.1 Flash 1214 | +1.2 [−2.3, 4.7] | 1.00 | +0.26 [−0.05, 0.54] | 0.11 | 0.24× | 4.93× |

Six comparisons against one reference put the Bonferroni threshold at 0.0083. Only Cascade's
review difference clears it; its pass-rate difference (p = 0.011) sits just above.

## What the numbers say

- **Six of the seven are indistinguishable on pass rate.** DeepSeek, Qwen4, Qwen 3.8 27B,
  Inkling and Muse passed 83 to 85 of 86, and Mistral 81. With two rounds, no difference among
  them comes near significance; only Cascade stands apart.
- **Qwen4 is the practical pick on this machine.** It matched the best pass rate in 3.8 hours,
  under a third of Qwen 3.8 27B's time and under a tenth of DeepSeek's. Its MTP drafter runs it at
  82 tokens a second, the fastest here. Its reviews trail slightly on general capability
  (games reviewed 6.18 against 6.67), as in December.
- **DeepSeek V4.1 Flash 1214 wrote the best-reviewed work**: 7.23 overall, +0.26 against Qwen
  3.8 27B (p = 0.11), and the highest on three of the four task sets (Qwen 3.8 27B edged it on
  engineering work, 7.45 to 7.38). It runs at 9 tokens a second with most of its 366 GB
  file read from disk as needed, so each trial took about five times as long, 48.6 hours in all. Nothing
  timed out: the harness stretches each model's time limits by its measured decode rate.
- **Muse Glimmer 1.5 and Mistral 5 Nano came next on review** (7.00 each). Muse is
  dense and ran without a drafter, so it was slow (13 tokens a second, 15.9 hours). Four of
  Mistral's five failures came from Gezel bugs, three of them exposed by the order in which it
  writes tool arguments; all four are fixed.
- **Nemotron Cascade 3 is the one clear step down.** It failed 12 of 86 and was reviewed lowest
  on three of the four task sets. Six failures carry no flag at all: a spreadsheet model that never
  recomputes when an input changes (both rounds), a deck that cited its source with numbered
  footnotes instead of the form the book asks for, two craftbooks it could not author, and a Meester turn that searched memory
  instead of starting the work. Most of the flagged six were genuine misses too, made harder to
  recover from by a bug or by the harness.

## Against earlier rounds

Qwen 3.8 27B, Qwen4 and Inkling also ran in the December 4 round (native 0.1.66, three
rounds, corrected verdicts), and Qwen4 in the December 9 sizes round. Paired by scenario, no
model's pass rate or review moved: Qwen 3.8 27B −0.8 points (p = 0.75), Qwen4 +2.7 (p = 0.25)
and +1.9 against the sizes round (p = 0.50), Inkling +3.1 (p = 0.22). Reviews are compared on
the 16 artifact rubrics both rounds share, since this round reviews the three code-change books
on their work record; no review difference reaches p = 0.2. Qwen4 decodes 58% faster than on
December 4, when its entry had no MTP drafter, and 5% faster than in the sizes round, which
had one. Engine, harness and grading all changed between the rounds, so these comparisons are
descriptive.

## Grading corrections

Six failed trials were regraded after grader defects were found during the run. Each was
re-judged from the files the trial left, with nothing rerun, and corrected only when nothing
else failed.

| Correction | Trials |
|---|---|
| A deck citing "Source: source/brief.md" was not counted as a citation | Inkling r1, Muse r2 |
| A report floor of 1,000 bytes where the outcome contract asks for 500 | Mistral r1 |
| The edit-midtask grader judged the newest task, not the seeded one | Cascade r1 |
| The owner check read the question "Who owns the launch event…?" as a claim | Mistral r2 |
| Two meeting-followup wording checks misread correct text | Cascade r2 |

## Failures Gezel caused

Seventeen failures stand but are flagged, because something other than the model shaped them.
Ten were Gezel bugs, fixed in source during or after the run:

- **write_task_note argument order** (Mistral, three trials). llama.cpp's tool grammar writes
  arguments in declared order; Mistral writes `stepId` before the note's text, so the grammar
  ended the call before the body. Fixed by declaring `stepId` first. The same cause made
  `message_gezel` lose its recipient in every Mistral call; its recipient is now required and
  declared first.
- **Repair messages that named tools the repair clamp had removed** (Muse twice, Mistral once).
  The harness's repair message said to rewrite the report with `write_artifact`, but the clamp
  left the repairing gezel only workspace tools. The clamp now keeps any drawer tool the message
  names.
- **An undeclared `{{workPath}}` in a gate** (Cascade twice). The runtime left the token in
  place and the step could never pass. An undeclared `workPath` now means the task's folder.
- **Thinking that stops at the engine's budget** (Cascade). Three turns ended empty when
  llama-server closed the reasoning at its budget. Such a turn now retries with thinking off.
- **A gate script's list of problems** (Qwen4). The gate returned its problems as an array
  where the runtime accepted only a string, so every run faulted and paused the task. The
  runtime now joins the lines. In 9 of the 14 gate-script trials, models also called
  `gateResult` with their list of check results, which the helper refused; it now accepts one.

The other seven: three where the harness's repair feedback pointed at the wrong section or
file, three where its messages reached a gezel that could not act on them or arrived out of
date, and one where the setup created two gezels of one name.

## Notes on the run

- One daemon build served every cell (gezel e0129087d, built December 23). Runtime fixes were
  made in source only. The harness runs from source, and five harness fixes went in during the
  run; each cell's tree is recorded.
- The machine shut down cleanly on December 25 during DeepSeek's round-1 complex-workflow
  cell. That cell was run again from the start on December 28; its two trials from before the
  shutdown are kept and not scored.
- One review is missing for a reason other than the model: Mistral's round-2 A/B test readout
  passed every check, but the judge sweep recorded no review. The sweep books a failed judge
  call as a missing artifact, so the review is listed as excluded.
- Inkling's 24 constrained-turn cutoffs fell in eight trials, in the same scenarios as in
  December. Six of the eight passed; the other two are its round-1 schema-migration and the
  edit-midtask trial with the setup defect.
- Memory is left out of the scorecard table, because the per-process measurement cannot see
  the GPU's share of the GB10's shared memory. The machine figures above include everything
  running.

The full tables, per scenario, are in [results.md](results.md); the plan and the running log of
the round, including every failure investigated, are in [PLAN.md](PLAN.md).
