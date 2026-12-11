# Qwen4 35B-A3B at five quantizations: results

645 trials read; 0 ran a speculation mode other than MTP; 0 (model, scenario, round) cells without exactly one trial. Reviews: claude-sonnet-5-5 (0 by any other model). No grader corrections: the round was graded live by the corrected graders.

## Pass rate

| Arm | Passed | Pass % | core | productivity | developer | complex-work | R1 | R2 | R3 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Q4 (ggml-org Q4_K_M, catalog) | 125/129 | 96.9 | 33/33 | 38/39 | 30/30 | 24/27 | 41 | 41 | 43 |
| Q2 (unsloth UD-Q2_K_XL) | 123/129 | 95.3 | 33/33 | 36/39 | 30/30 | 24/27 | 40 | 41 | 42 |
| Q3 (unsloth UD-Q3_K_XL) | 124/129 | 96.1 | 33/33 | 37/39 | 30/30 | 24/27 | 42 | 41 | 41 |
| Q4 unsloth (UD-Q4_K_XL) | 122/129 | 94.6 | 32/33 | 37/39 | 30/30 | 23/27 | 41 | 39 | 42 |
| Q8 (ggml-org Q8_0) | 125/129 | 96.9 | 33/33 | 36/39 | 30/30 | 26/27 | 43 | 41 | 41 |

## Review (Claude Sonnet 5.5, advisory)

Artifact reviews judge each scenario's deliverable on its rubric; work-record reviews judge the three code-change books on the History of tool calls, test runs and edits plus the final change (`scripts/judge-work-record.mts`).

| Arm | Reviewed | Mean | R1 | R2 | R3 | core | productivity | developer | complex-work | Artifact reviews | Work-record reviews |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Q4 (ggml-org Q4_K_M, catalog) | 57 | 6.94 | 6.98 | 6.86 | 6.98 | 6.27 (9) | 7.04 (27) | 7.26 (18) | 6.13 (3) | 6.86 (48) | 7.36 (9) |
| Q2 (unsloth UD-Q2_K_XL) | 57 | 6.88 | 6.84 | 6.86 | 6.94 | 6.46 (9) | 6.94 (27) | 7.14 (18) | 6.00 (3) | 6.83 (48) | 7.11 (9) |
| Q3 (unsloth UD-Q3_K_XL) | 57 | 6.81 | 6.73 | 6.85 | 6.86 | 5.98 (9) | 6.94 (27) | 7.18 (18) | 5.93 (3) | 6.71 (48) | 7.36 (9) |
| Q4 unsloth (UD-Q4_K_XL) | 57 | 6.85 | 6.84 | 6.94 | 6.77 | 6.50 (9) | 6.98 (27) | 7.02 (18) | 5.73 (3) | 6.82 (48) | 7.01 (9) |
| Q8 (ggml-org Q8_0) | 57 | 6.81 | 6.67 | 6.77 | 6.99 | 6.13 (9) | 6.89 (27) | 7.14 (18) | 6.20 (3) | 6.75 (48) | 7.13 (9) |

## Performance

| Arm | Drafter | Draft acceptance % | Median decode t/s | Median prefill t/s | Median trial min | Total h | core h | productivity h | developer h | complex-work h | Input Mtok | Output Mtok | Peak machine memory GB (median / max) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Q4 (ggml-org Q4_K_M, catalog) | mtp-Qwen4-35B-A3B-Q4_0.gguf | 64.9 | 78.3 | 1694 | 1.4 | 5.2 | 0.6 | 1.2 | 1.1 | 2.3 | 5.5 | 0.89 | 40 / 51 |
| Q2 (unsloth UD-Q2_K_XL) | built-in MTP head | 77.4 | 92.8 | 1691 | 1.3 | 5.3 | 0.6 | 1.3 | 0.9 | 2.6 | 6.2 | 0.99 | 34 / 46 |
| Q3 (unsloth UD-Q3_K_XL) | built-in MTP head | 78.4 | 86.4 | 1690 | 1.3 | 5.0 | 0.6 | 1.2 | 1.0 | 2.1 | 5.8 | 0.89 | 37 / 49 |
| Q4 unsloth (UD-Q4_K_XL) | built-in MTP head | 77.9 | 82.5 | 1601 | 1.4 | 6.1 | 0.6 | 1.3 | 1.0 | 3.2 | 6.9 | 1.01 | 42 / 53 |
| Q8 (ggml-org Q8_0) | mtp-Qwen4-35B-A3B-Q4_0.gguf | 63.4 | 65.7 | 1328 | 1.7 | 6.4 | 0.8 | 1.5 | 1.2 | 2.9 | 5.8 | 0.94 | 54 / 66 |

## Each arm against the catalog Q4, paired by scenario

Pass: per-scenario rate over three rounds, minus the catalog Q4, averaged over 43 scenarios; review: the same over the 19 reviewed scenarios. 95% bootstrap interval over scenarios; exact two-sided sign-flip p. Speed and time: geometric mean over scenarios of the per-scenario ratio, with a bootstrap interval.

| Arm | Pass diff (pts) | CI | p | Review diff | CI | p | Decode speed | CI | Trial time | CI |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Q2 | -1.6 | [-6.2, 3.1] | 1 | -0.06 | [-0.19, 0.06] | 0.355 | +19% | [+18%, +20%] | -1% | [-9%, +9%] |
| Q3 | -0.8 | [-4.7, 3.9] | 1 | -0.13 | [-0.22, -0.04] | 0.021 | +11% | [+10%, +12%] | -4% | [-9%, +2%] |
| Q4 unsloth | -2.3 | [-7.0, 2.3] | 0.563 | -0.09 | [-0.29, 0.12] | 0.426 | +6% | [+5%, +7%] | +1% | [-6%, +11%] |
| Q8 | 0.0 | [-3.1, 3.9] | 1 | -0.13 | [-0.26, -0.01] | 0.066 | -15% | [-15%, -15%] | +22% | [+16%, +30%] |

### By suite

| Arm | Suite | Pass diff (pts) | CI | p | Review diff (scenarios) | CI | p |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Q2 | core | 0.0 | [0.0, 0.0] | 1 | 0.19 (3) | [-0.07, 0.40] | 0.5 |
| Q2 | productivity | -5.1 | [-15.4, 0.0] | 1 | -0.11 (9) | [-0.30, 0.08] | 0.344 |
| Q2 | developer | 0.0 | [0.0, 0.0] | 1 | -0.11 (6) | [-0.31, 0.03] | 0.5 |
| Q2 | complex-work | 0.0 | [-22.2, 22.2] | 1 | -0.13 (1) | [-0.13, -0.13] | 1 |
| Q3 | core | 0.0 | [0.0, 0.0] | 1 | -0.29 (3) | [-0.47, -0.07] | 0.25 |
| Q3 | productivity | -2.6 | [-7.7, 0.0] | 1 | -0.10 (9) | [-0.24, 0.05] | 0.258 |
| Q3 | developer | 0.0 | [0.0, 0.0] | 1 | -0.08 (6) | [-0.23, 0.03] | 0.75 |
| Q3 | complex-work | 0.0 | [-14.8, 18.5] | 1 | -0.20 (1) | [-0.20, -0.20] | 1 |
| Q4 unsloth | core | -3.0 | [-9.1, 0.0] | 1 | 0.23 (3) | [-0.33, 0.93] | 0.75 |
| Q4 unsloth | productivity | -2.6 | [-7.7, 0.0] | 1 | -0.07 (9) | [-0.30, 0.21] | 0.641 |
| Q4 unsloth | developer | 0.0 | [0.0, 0.0] | 1 | -0.24 (6) | [-0.62, 0.11] | 0.344 |
| Q4 unsloth | complex-work | -3.7 | [-25.9, 18.5] | 1 | -0.40 (1) | [-0.40, -0.40] | 1 |
| Q8 | core | 0.0 | [0.0, 0.0] | 1 | -0.13 (3) | [-0.50, 0.17] | 0.75 |
| Q8 | productivity | -5.1 | [-12.8, 0.0] | 0.5 | -0.16 (9) | [-0.33, 0.01] | 0.125 |
| Q8 | developer | 0.0 | [0.0, 0.0] | 1 | -0.12 (6) | [-0.37, 0.12] | 0.438 |
| Q8 | complex-work | 7.4 | [0.0, 22.2] | 1 | 0.07 (1) | [0.07, 0.07] | 1 |

## Scenario matrix (passes of 3 · review mean where reviewed; † work-record review)

| Scenario | Q4 | Q2 | Q3 | Q4 unsloth | Q8 |
| --- | --- | --- | --- | --- | --- |
| core/conflict-synthesis | 3 | 3 | 3 | 3 | 3 |
| core/data-wrangle | 3 | 3 | 3 | 3 | 3 |
| core/failing-tests-spec | 3 | 3 | 3 | 3 | 3 |
| core/incident-postmortem | 3 | 3 | 3 | 3 | 3 |
| core/ops-runbook-anomaly | 3 | 3 | 3 | 3 | 3 |
| core/petshop | 3 · 6.5 | 3 · 6.8 | 3 · 6.2 | 3 · 6.6 | 3 · 6.7 |
| core/plan-and-estimate | 3 | 3 | 3 | 2 | 3 |
| core/schema-migration | 3 | 3 | 3 | 3 | 3 |
| core/symptom-debug | 3 | 3 | 3 | 3 | 3 |
| core/tankcombat | 3 · 5.1 | 3 · 5.5 | 3 · 5.0 | 3 · 6.0 | 3 · 5.0 |
| core/tictactoe | 3 · 7.2 | 3 · 7.1 | 3 · 6.7 | 3 · 6.8 | 3 · 6.7 |
| productivity/conflict-synthesis | 3 | 1 | 3 | 3 | 3 |
| productivity/constrained-comms | 3 | 3 | 3 | 3 | 3 |
| productivity/craftbook-ab-test-readout | 3 · 8.8 | 3 · 8.5 | 3 · 8.7 | 3 · 8.5 | 3 · 8.6 |
| productivity/craftbook-annotated-bibliography | 3 · 7.1 | 3 · 6.9 | 3 · 6.9 | 3 · 7.1 | 3 · 6.5 |
| productivity/craftbook-powerpoint-deck | 2 · 6.0 | 2 · 5.6 | 2 · 5.5 | 2 · 5.9 | 1 · 5.8 |
| productivity/craftbook-research-to-document | 3 · 8.1 | 3 · 8.1 | 3 · 8.1 | 3 · 7.9 | 3 · 8.0 |
| productivity/craftbook-spreadsheet-model | 3 · 6.5 | 3 · 6.5 | 3 · 6.3 | 3 · 6.5 | 3 · 6.2 |
| productivity/craftbook-week-plan | 3 · 6.7 | 3 · 6.7 | 3 · 6.4 | 3 · 7.5 | 3 · 6.9 |
| productivity/docblocks-theme-roundtrip | 3 · 6.6 | 3 · 5.9 | 3 · 6.8 | 3 · 5.9 | 3 · 6.6 |
| productivity/meeting-followup | 3 · 6.4 | 3 · 6.6 | 3 · 6.3 | 3 · 6.1 | 2 · 6.0 |
| productivity/plan-and-estimate | 3 | 3 | 3 | 3 | 3 |
| productivity/records-intake | 3 | 3 | 3 | 3 | 3 |
| productivity/wikipedia-research-brief | 3 · 7.3 | 3 · 7.6 | 2 · 7.5 | 2 · 7.4 | 3 · 7.5 |
| developer/craftbook-api-contract-review | 3 · 7.5 | 3 · 7.5 | 3 · 7.5 | 3 · 7.2 | 3 · 7.2 |
| developer/craftbook-bug-fix-tdd † | 3 · 7.2 | 3 · 7.2 | 3 · 7.3 | 3 · 7.6 | 3 · 7.3 |
| developer/craftbook-code-review | 3 · 7.5 | 3 · 7.5 | 3 · 7.5 | 3 · 7.7 | 3 · 7.8 |
| developer/craftbook-codemod-sweep † | 3 · 7.2 | 3 · 7.0 | 3 · 7.2 | 3 · 6.9 | 3 · 6.6 |
| developer/craftbook-deep-security-review | 3 · 6.5 | 3 · 6.5 | 3 · 6.0 | 3 · 6.2 | 3 · 6.4 |
| developer/craftbook-refactor-module † | 3 · 7.7 | 3 · 7.1 | 3 · 7.6 | 3 · 6.6 | 3 · 7.5 |
| developer/dev-craftbook-routing | 3 | 3 | 3 | 3 | 3 |
| developer/fix-squisq-bugs | 3 | 3 | 3 | 3 | 3 |
| developer/interface-contract | 3 | 3 | 3 | 3 | 3 |
| developer/large-pr-review | 3 | 3 | 3 | 3 | 3 |
| complex-work/craftbook-author-fanout | 2 | 2 | 1 | 1 | 2 |
| complex-work/craftbook-author-gate-script | 3 | 1 | 2 | 1 | 3 |
| complex-work/craftbook-author-linear | 1 | 3 | 3 | 3 | 3 |
| complex-work/craftbook-author-params | 3 | 3 | 3 | 3 | 3 |
| complex-work/craftbook-edit-midtask | 3 | 3 | 3 | 3 | 3 |
| complex-work/craftbook-export-generalize | 3 | 3 | 3 | 3 | 3 |
| complex-work/craftbook-find-vs-create | 3 | 3 | 3 | 3 | 3 |
| complex-work/craftbook-invoice-run | 3 · 6.1 | 3 · 6.0 | 3 · 5.9 | 3 · 5.7 | 3 · 6.2 |
| complex-work/craftbook-route-multi | 3 | 3 | 3 | 3 | 3 |

## Failures by scenario (round: failure mode)

- **Q4 (ggml-org Q4_K_M, catalog)** (4): craftbook-author-fanout (1:model-stuck); craftbook-author-linear (1:model-stuck, 2:model-stuck); craftbook-powerpoint-deck (2:success-check-false)
- **Q2 (unsloth UD-Q2_K_XL)** (6): craftbook-author-fanout (1:model-stuck); craftbook-author-gate-script (1:model-stuck, 2:model-stuck); craftbook-powerpoint-deck (1:success-check-false); conflict-synthesis (2:model-stuck, 3:model-stuck)
- **Q3 (unsloth UD-Q3_K_XL)** (5): craftbook-author-fanout (1:model-stuck, 2:model-stuck); craftbook-powerpoint-deck (2:success-check-false); craftbook-author-gate-script (3:chat-stalled); wikipedia-research-brief (3:model-stuck)
- **Q4 unsloth (UD-Q4_K_XL)** (7): craftbook-author-fanout (1:model-stuck, 2:model-stuck); craftbook-author-gate-script (1:chat-stalled, 2:model-stuck); plan-and-estimate (2:model-stuck); craftbook-powerpoint-deck (2:success-check-false); wikipedia-research-brief (3:model-stuck)
- **Q8 (ggml-org Q8_0)** (4): craftbook-powerpoint-deck (2:success-check-false, 3:success-check-false); meeting-followup (2:model-stuck); craftbook-author-fanout (3:model-stuck)

## Failure modes and cut-offs

- Q4 (ggml-org Q4_K_M, catalog): {"model-stuck":3,"success-check-false":1}; wall-clock stops 0; 0 constrained-turn aborts; 0 ramble aborts
- Q2 (unsloth UD-Q2_K_XL): {"model-stuck":5,"success-check-false":1}; wall-clock stops 0; 0 constrained-turn aborts; 0 ramble aborts
- Q3 (unsloth UD-Q3_K_XL): {"model-stuck":3,"success-check-false":1,"chat-stalled":1}; wall-clock stops 0; 0 constrained-turn aborts; 0 ramble aborts
- Q4 unsloth (UD-Q4_K_XL): {"model-stuck":5,"chat-stalled":1,"success-check-false":1}; wall-clock stops 0; 0 constrained-turn aborts; 0 ramble aborts
- Q8 (ggml-org Q8_0): {"success-check-false":2,"model-stuck":2}; wall-clock stops 0; 0 constrained-turn aborts; 1 ramble aborts
