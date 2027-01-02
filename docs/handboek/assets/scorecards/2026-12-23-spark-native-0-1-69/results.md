# Seven-model scorecard, native 0.1.69: results

602 trials read over round(s) 1, 2; 0 ran a speculation mode other than the catalog's; 0 (model, scenario, round) cells without exactly one trial. Reviews: claude-sonnet-5-5 (0 by any other model).

## Pass rate

Passed counts regraded verdicts (`regrade.json`: grader defects corrected from the saved files, no rerun). Raw is the verdict the run recorded. Execution-bug fails are failures caused by a Gezel bug found and fixed during the run; they stay failures in every column.

| Model | Passed | Pass % | Raw passed | Execution-bug fails | core | productivity | developer | complex-work | R1 | R2 | R3 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Qwen 3.8 27B (Q4) | 84/86 | 97.7 | 84/86 | 0 | 21/22 | 26/26 | 20/20 | 17/18 | 42 | 42 | 0 |
| Qwen4 35B-A3B (Q4) | 85/86 | 98.8 | 85/86 | 1 | 22/22 | 26/26 | 20/20 | 17/18 | 42 | 43 | 0 |
| Inkling 2 Mini (NVFP4) | 84/86 | 97.7 | 83/86 | 0 | 21/22 | 26/26 | 20/20 | 17/18 | 41 | 43 | 0 |
| Muse Glimmer 1.5 30B (Q4) | 83/86 | 96.5 | 82/86 | 2 | 22/22 | 26/26 | 18/20 | 17/18 | 41 | 42 | 0 |
| Nemotron Cascade 3 30B (Q4) | 74/86 | 86.0 | 72/86 | 3 | 21/22 | 23/26 | 18/20 | 12/18 | 35 | 39 | 0 |
| Mistral 5 Nano 95B-A7B (MXFP4) | 81/86 | 94.2 | 79/86 | 4 | 22/22 | 26/26 | 16/20 | 17/18 | 41 | 40 | 0 |
| DeepSeek V4.1 Flash 1214 (Q2, ds4) | 85/86 | 98.8 | 85/86 | 0 | 22/22 | 26/26 | 20/20 | 17/18 | 43 | 42 | 0 |

## Review (Claude Sonnet 5.5, advisory)

Artifact reviews judge each scenario's deliverable on its rubric; work-record reviews judge the three code-change books on the History of tool calls, test runs and edits plus the final change (`scripts/judge-work-record.mts`).

| Model | Reviewed | Mean | R1 | R2 | R3 | core | productivity | developer | complex-work | Artifact reviews | Work-record reviews |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Qwen 3.8 27B (Q4) | 38 | 6.96 | 6.78 | 7.14 | - | 6.67 (6) | 6.91 (18) | 7.45 (12) | 5.40 (2) | 6.86 (32) | 7.50 (6) |
| Qwen4 35B-A3B (Q4) | 38 | 6.79 | 6.67 | 6.92 | - | 6.18 (6) | 6.82 (18) | 7.23 (12) | 5.80 (2) | 6.75 (32) | 7.03 (6) |
| Inkling 2 Mini (NVFP4) | 38 | 6.77 | 6.88 | 6.67 | - | 6.22 (6) | 6.87 (18) | 7.13 (12) | 5.40 (2) | 6.63 (32) | 7.52 (6) |
| Muse Glimmer 1.5 30B (Q4) | 38 | 7.00 | 7.02 | 6.98 | - | 6.65 (6) | 7.08 (18) | 7.35 (12) | 5.20 (2) | 6.94 (32) | 7.32 (6) |
| Nemotron Cascade 3 30B (Q4) | 36 | 6.28 | 6.27 | 6.29 | - | 5.52 (5) | 6.33 (18) | 6.71 (11) | 5.40 (2) | 6.10 (30) | 7.18 (6) |
| Mistral 5 Nano 95B-A7B (MXFP4) | 37 | 7.00 | 6.95 | 7.04 | - | 6.65 (6) | 7.07 (17) | 7.35 (12) | 5.30 (2) | 6.92 (31) | 7.42 (6) |
| DeepSeek V4.1 Flash 1214 (Q2, ds4) | 38 | 7.23 | 7.18 | 7.27 | - | 7.10 (6) | 7.22 (18) | 7.37 (12) | 6.80 (2) | 7.09 (32) | 7.93 (6) |

## Performance

| Model | Windows | KV plan | Drafter | Draft acceptance % | Median decode t/s | Median prefill t/s | Median trial min | Total h | core h | productivity h | developer h | complex-work h | Input Mtok | Output Mtok | Peak machine memory GB (median / max) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Qwen 3.8 27B (Q4) | 262144 | kv=f16 | Qwen3.8-27B-DFlash2-Q4_K_M.gguf | 56.6 | 37.1 | 882 | 2.6 | 13.0 | 0.8 | 1.3 | 1.8 | 9.1 | 11.6 | 0.90 | 46 / 64 |
| Qwen4 35B-A3B (Q4) | 262144 | kv=f16 | mtp-Qwen4-35B-A3B-Q4_0.gguf | 67.3 | 81.7 | 1714 | 1.2 | 3.8 | 0.4 | 0.6 | 1.0 | 1.8 | 3.2 | 0.70 | 40 / 55 |
| Inkling 2 Mini (NVFP4) | 262144 | kv=f16 | dspark-Inkling-2-Mini-Q8_0.gguf | 74.7 | 55.2 | 611 | 2.2 | 7.0 | 1.0 | 1.3 | 1.2 | 3.5 | 4.7 | 0.67 | 40 / 56 |
| Muse Glimmer 1.5 30B (Q4) | 262144 | kv=f16 | none | - | 13.0 | 1089 | 5.4 | 15.9 | 1.8 | 2.4 | 3.2 | 8.5 | 3.5 | 0.65 | 29 / 41 |
| Nemotron Cascade 3 30B (Q4) | 262144 | kv=f16 | none | - | 69.7 | 1877 | 3.0 | 10.2 | 0.9 | 1.4 | 1.5 | 6.5 | 4.3 | 1.91 | 35 / 40 |
| Mistral 5 Nano 95B-A7B (MXFP4) | 262144 | kv=f16 | none | - | 35.5 | 1013 | 3.2 | 8.5 | 1.2 | 1.3 | 1.9 | 4.2 | 3.2 | 0.78 | 65 / 76 |
| DeepSeek V4.1 Flash 1214 (Q2, ds4) | - | - | none | - | 8.9 | 88 | 14.7 | 48.6 | 3.8 | 7.2 | 7.3 | 30.3 | 5.9 | 1.11 | 94 / 104 |

## Each model against Qwen 3.8 27B, paired by scenario

Pass: per-scenario pass rate over the rounds run, minus Qwen 3.8 27B, averaged over the scenarios both ran; review: the same over reviewed scenarios. 95% bootstrap interval over scenarios; exact two-sided sign-flip p. Speed and time: geometric mean over scenarios of the per-scenario ratio, with a bootstrap interval.

| Model | Pass diff (pts) | CI | p | Review diff | CI | p | Decode speed | CI | Trial time | CI |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Qwen4 | 1.2 | [-2.3, 4.7] | 1 | -0.17 | [-0.43, 0.07] | 0.229 | +119% | [+113%, +125%] | -55% | [-61%, -48%] |
| Inkling | 0.0 | [-4.7, 4.7] | 1 | -0.19 | [-0.40, 0.01] | 0.1 | +47% | [+43%, +52%] | -17% | [-31%, -0%] |
| Muse 1.5 | -1.2 | [-8.1, 4.7] | 1 | 0.04 | [-0.14, 0.22] | 0.714 | -65% | [-67%, -64%] | +79% | [+55%, +106%] |
| Cascade | -11.6 | [-19.8, -4.7] | 0.011 | -0.66 | [-0.99, -0.36] | <0.001 | +83% | [+77%, +90%] | +5% | [-14%, +27%] |
| Mistral Nano | -3.5 | [-10.5, 2.3] | 0.531 | 0.07 | [-0.18, 0.29] | 0.601 | -6% | [-10%, -2%] | +15% | [-5%, +38%] |
| DeepSeek | 1.2 | [-2.3, 4.7] | 1 | 0.26 | [-0.05, 0.54] | 0.107 | -76% | [-77%, -75%] | +393% | [+335%, +463%] |

### By suite

| Model | Suite | Pass diff (pts) | CI | p | Review diff (scenarios) | CI | p |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Qwen4 | core | 4.5 | [0.0, 13.6] | 1 | -0.48 (3) | [-0.55, -0.40] | 0.25 |
| Qwen4 | productivity | 0.0 | [0.0, 0.0] | 1 | -0.09 (9) | [-0.34, 0.18] | 0.563 |
| Qwen4 | developer | 0.0 | [0.0, 0.0] | 1 | -0.22 (6) | [-0.92, 0.28] | 0.813 |
| Qwen4 | complex-work | 0.0 | [-16.7, 16.7] | 1 | 0.40 (1) | [0.40, 0.40] | 1 |
| Inkling | core | 0.0 | [-13.6, 13.6] | 1 | -0.45 (3) | [-0.90, 0.10] | 0.5 |
| Inkling | productivity | 0.0 | [0.0, 0.0] | 1 | -0.04 (9) | [-0.31, 0.22] | 0.816 |
| Inkling | developer | 0.0 | [0.0, 0.0] | 1 | -0.32 (6) | [-0.72, 0.05] | 0.25 |
| Inkling | complex-work | 0.0 | [-16.7, 16.7] | 1 | 0.00 (1) | [0.00, 0.00] | 1 |
| Muse 1.5 | core | 4.5 | [0.0, 13.6] | 1 | -0.02 (3) | [-0.50, 0.35] | 1 |
| Muse 1.5 | productivity | 0.0 | [0.0, 0.0] | 1 | 0.17 (9) | [-0.04, 0.41] | 0.203 |
| Muse 1.5 | developer | -10.0 | [-30.0, 0.0] | 1 | -0.10 (6) | [-0.43, 0.27] | 0.625 |
| Muse 1.5 | complex-work | 0.0 | [-16.7, 16.7] | 1 | -0.20 (1) | [-0.20, -0.20] | 1 |
| Cascade | core | 0.0 | [-13.6, 13.6] | 1 | -1.10 (3) | [-1.80, -0.25] | 0.25 |
| Cascade | productivity | -11.5 | [-30.8, 0.0] | 0.5 | -0.58 (9) | [-1.02, -0.17] | 0.027 |
| Cascade | developer | -10.0 | [-25.0, 0.0] | 0.5 | -0.67 (6) | [-1.38, -0.20] | 0.063 |
| Cascade | complex-work | -27.8 | [-44.4, -11.1] | 0.063 | 0.00 (1) | [0.00, 0.00] | 1 |
| Mistral Nano | core | 4.5 | [0.0, 13.6] | 1 | -0.02 (3) | [-0.25, 0.35] | 1 |
| Mistral Nano | productivity | 0.0 | [0.0, 0.0] | 1 | 0.23 (9) | [-0.07, 0.48] | 0.176 |
| Mistral Nano | developer | -20.0 | [-40.0, 0.0] | 0.25 | -0.10 (6) | [-0.68, 0.44] | 0.813 |
| Mistral Nano | complex-work | 0.0 | [-16.7, 16.7] | 1 | -0.10 (1) | [-0.10, -0.10] | 1 |
| DeepSeek | core | 4.5 | [0.0, 13.6] | 1 | 0.43 (3) | [-0.25, 1.20] | 0.5 |
| DeepSeek | productivity | 0.0 | [0.0, 0.0] | 1 | 0.31 (9) | [0.04, 0.55] | 0.066 |
| DeepSeek | developer | 0.0 | [0.0, 0.0] | 1 | -0.07 (6) | [-0.75, 0.49] | 0.875 |
| DeepSeek | complex-work | 0.0 | [-16.7, 16.7] | 1 | 1.40 (1) | [1.40, 1.40] | 1 |

## Scenario matrix (passes of 2 · review mean where reviewed; † work-record review)

| Scenario | Qwen 27B | Qwen4 | Inkling | Muse 1.5 | Cascade | Mistral Nano | DeepSeek |
| --- | --- | --- | --- | --- | --- | --- | --- |
| core/conflict-synthesis | 1 | 2 | 2 | 2 | 2 | 2 | 2 |
| core/data-wrangle | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| core/failing-tests-spec | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| core/incident-postmortem | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| core/ops-runbook-anomaly | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| core/petshop | 2 · 7.0 | 2 · 6.7 | 2 · 6.2 | 2 · 6.5 | 1 · 5.8 | 2 · 6.9 | 2 · 6.8 |
| core/plan-and-estimate | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| core/schema-migration | 2 | 2 | 1 | 2 | 2 | 2 | 2 |
| core/symptom-debug | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| core/tankcombat | 2 · 5.8 | 2 · 5.3 | 2 · 5.3 | 2 · 6.2 | 2 · 4.0 | 2 · 6.2 | 2 · 7.0 |
| core/tictactoe | 2 · 7.2 | 2 · 6.7 | 2 · 7.3 | 2 · 7.3 | 2 · 6.9 | 2 · 6.9 | 2 · 7.5 |
| productivity/conflict-synthesis | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| productivity/constrained-comms | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| productivity/craftbook-ab-test-readout | 2 · 8.3 | 2 · 8.3 | 2 · 8.0 | 2 · 8.8 | 2 · 7.8 | 2 · 8.3 | 2 · 8.8 |
| productivity/craftbook-annotated-bibliography | 2 · 6.3 | 2 · 6.7 | 2 · 6.7 | 2 · 7.2 | 2 · 6.3 | 2 · 6.9 | 2 · 7.0 |
| productivity/craftbook-powerpoint-deck | 2 · 6.2 | 2 · 5.7 | 2 · 5.4 | 2 · 5.9 | 1 · 5.5 | 2 · 5.5 | 2 · 5.9 |
| productivity/craftbook-research-to-document | 2 · 7.7 | 2 · 7.8 | 2 · 8.2 | 2 · 8.0 | 2 · 8.2 | 2 · 8.0 | 2 · 8.0 |
| productivity/craftbook-spreadsheet-model | 2 · 6.4 | 2 · 7.0 | 2 · 6.9 | 2 · 6.7 | 0 · 5.9 | 2 · 7.2 | 2 · 7.3 |
| productivity/craftbook-week-plan | 2 · 6.8 | 2 · 6.5 | 2 · 6.5 | 2 · 6.9 | 2 · 5.3 | 2 · 7.3 | 2 · 6.4 |
| productivity/docblocks-theme-roundtrip | 2 · 6.8 | 2 · 6.2 | 2 · 6.5 | 2 · 6.5 | 2 · 6.5 | 2 · 6.5 | 2 · 7.0 |
| productivity/meeting-followup | 2 · 6.3 | 2 · 6.3 | 2 · 6.5 | 2 · 6.3 | 2 · 5.8 | 2 · 6.8 | 2 · 6.5 |
| productivity/plan-and-estimate | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| productivity/records-intake | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| productivity/wikipedia-research-brief | 2 · 7.4 | 2 · 6.9 | 2 · 7.3 | 2 · 7.5 | 2 · 5.7 | 2 · 7.8 | 2 · 8.0 |
| developer/craftbook-api-contract-review | 2 · 7.8 | 2 · 8.3 | 2 · 7.3 | 2 · 8.4 | 2 · 7.3 | 2 · 8.5 | 2 · 7.8 |
| developer/craftbook-bug-fix-tdd † | 2 · 7.3 | 2 · 7.3 | 2 · 7.3 | 2 · 7.3 | 2 · 7.3 | 2 · 7.7 | 2 · 7.7 |
| developer/craftbook-code-review | 2 · 7.8 | 2 · 7.5 | 2 · 7.5 | 2 · 7.3 | 1 · 7.5 | 2 · 7.5 | 2 · 7.5 |
| developer/craftbook-codemod-sweep † | 2 · 7.8 | 2 · 6.0 | 2 · 7.5 | 2 · 7.2 | 2 · 7.2 | 0 · 6.7 | 2 · 7.8 |
| developer/craftbook-deep-security-review | 2 · 6.7 | 2 · 6.5 | 2 · 5.5 | 0 · 6.5 | 1 · 4.3 | 1 · 5.8 | 2 · 5.2 |
| developer/craftbook-refactor-module † | 2 · 7.3 | 2 · 7.8 | 2 · 7.7 | 2 · 7.5 | 2 · 7.0 | 1 · 7.8 | 2 · 8.3 |
| developer/dev-craftbook-routing | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| developer/fix-squisq-bugs | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| developer/interface-contract | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| developer/large-pr-review | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| complex-work/craftbook-author-fanout | 1 | 2 | 2 | 2 | 0 | 2 | 2 |
| complex-work/craftbook-author-gate-script | 2 | 1 | 2 | 1 | 1 | 2 | 1 |
| complex-work/craftbook-author-linear | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| complex-work/craftbook-author-params | 2 | 2 | 2 | 2 | 1 | 2 | 2 |
| complex-work/craftbook-edit-midtask | 2 | 2 | 1 | 2 | 2 | 1 | 2 |
| complex-work/craftbook-export-generalize | 2 | 2 | 2 | 2 | 1 | 2 | 2 |
| complex-work/craftbook-find-vs-create | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| complex-work/craftbook-invoice-run | 2 · 5.4 | 2 · 5.8 | 2 · 5.4 | 2 · 5.2 | 2 · 5.4 | 2 · 5.3 | 2 · 6.8 |
| complex-work/craftbook-route-multi | 2 | 2 | 2 | 2 | 1 | 2 | 2 |

## Against earlier rounds (regression check), paired by scenario

Earlier verdicts are the regraded ones where a ledger exists. The harness changed between rounds; read a scenario's trials before calling a drop a regression.

| Model | Earlier round | Now passed | Then passed | Pass diff (pts) | p | Review diff | Decode speed | Lower now | Higher now |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Qwen 27B | 2026-12-04 (native 0.1.66, regraded) | 84/86 | 127/129 | -0.8 | 0.75 | 0.15 | -1% | craftbook-author-fanout 0.50 vs 1.00; conflict-synthesis 0.50 vs 1.00 | craftbook-export-generalize 1.00 vs 0.67; constrained-comms 1.00 vs 0.67 |
| Qwen4 | 2026-12-04 (native 0.1.66, regraded) | 85/86 | 124/129 | 2.7 | 0.25 | 0.01 | +58% | - | craftbook-author-fanout 1.00 vs 0.33; craftbook-author-gate-script 0.50 vs 0.33; craftbook-codemod-sweep 1.00 vs 0.67 |
| Inkling | 2026-12-04 (native 0.1.66, regraded) | 84/86 | 122/129 | 3.1 | 0.219 | 0.10 | +5% | craftbook-edit-midtask 0.50 vs 0.67; schema-migration 0.50 vs 0.67 | craftbook-author-fanout 1.00 vs 0.67; craftbook-author-gate-script 1.00 vs 0.33; craftbook-export-generalize 1.00 vs 0.67; plan-and-estimate 1.00 vs 0.67 |
| Qwen4 | 2026-12-09 sizes (native 0.1.66) | 85/86 | 125/129 | 1.9 | 0.5 | -0.11 | +5% | craftbook-author-gate-script 0.50 vs 1.00 | craftbook-author-fanout 1.00 vs 0.67; craftbook-author-linear 1.00 vs 0.33; craftbook-powerpoint-deck 1.00 vs 0.67 |

## Failures by scenario (round: failure mode)

- **Qwen 3.8 27B (Q4)** (2): craftbook-author-fanout (1:model-stuck [harness-nudge]); conflict-synthesis (2:model-stuck [grader-feedback])
- **Qwen4 35B-A3B (Q4)** (1): craftbook-author-gate-script (1:chat-stalled [execution-bug])
- **Inkling 2 Mini (NVFP4)** (2): craftbook-edit-midtask (1:model-stuck [harness-setup]); schema-migration (1:model-stuck)
- **Muse Glimmer 1.5 30B (Q4)** (3): craftbook-author-gate-script (1:model-stuck); craftbook-deep-security-review (1:model-stuck [execution-bug], 2:model-stuck [execution-bug])
- **Nemotron Cascade 3 30B (Q4)** (12): craftbook-author-fanout (1:model-stuck, 2:model-stuck [execution-bug]); craftbook-author-gate-script (1:model-stuck); craftbook-author-params (1:model-stuck [execution-bug]); craftbook-route-multi (1:chat-stalled [harness-nudge]); petshop (1:chat-stalled); craftbook-code-review (1:chat-stalled [execution-bug]); craftbook-deep-security-review (1:model-stuck [grader-feedback]); craftbook-spreadsheet-model (1:success-check-false, 2:success-check-false); craftbook-export-generalize (2:model-stuck [grader-feedback]); craftbook-powerpoint-deck (2:success-check-false)
- **Mistral 5 Nano 95B-A7B (MXFP4)** (5): craftbook-codemod-sweep (1:success-check-false [execution-bug], 2:success-check-false [execution-bug]); craftbook-refactor-module (1:success-check-false [execution-bug]); craftbook-edit-midtask (2:model-stuck); craftbook-deep-security-review (2:model-stuck [execution-bug])
- **DeepSeek V4.1 Flash 1214 (Q2, ds4)** (1): craftbook-author-gate-script (2:model-stuck [harness-nudge])

## Failure modes and cut-offs

- Qwen 3.8 27B (Q4): {"model-stuck":2}; wall-clock stops 0; 0 constrained-turn aborts; 0 ramble aborts
- Qwen4 35B-A3B (Q4): {"chat-stalled":1}; wall-clock stops 0; 0 constrained-turn aborts; 0 ramble aborts
- Inkling 2 Mini (NVFP4): {"model-stuck":2}; wall-clock stops 0; 24 constrained-turn aborts; 0 ramble aborts
- Muse Glimmer 1.5 30B (Q4): {"model-stuck":3}; wall-clock stops 0; 0 constrained-turn aborts; 0 ramble aborts
- Nemotron Cascade 3 30B (Q4): {"model-stuck":6,"chat-stalled":3,"success-check-false":3}; wall-clock stops 0; 0 constrained-turn aborts; 0 ramble aborts
- Mistral 5 Nano 95B-A7B (MXFP4): {"success-check-false":3,"model-stuck":2}; wall-clock stops 0; 0 constrained-turn aborts; 0 ramble aborts
- DeepSeek V4.1 Flash 1214 (Q2, ds4): {"model-stuck":1}; wall-clock stops 0; 0 constrained-turn aborts; 0 ramble aborts
