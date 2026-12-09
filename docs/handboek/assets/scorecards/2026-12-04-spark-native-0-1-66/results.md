# Five-model scorecard, native 0.1.66: results

645 trials read; 0 excluded for running the wrong speculation mode; 0 (model, scenario, round) cells without exactly one trial. Judge: claude-sonnet-5-5 (0 judgments by any other model).

## Pass rate

| Model | Passed | Pass % | Without the 5 caveat books | core | productivity | developer | complex-work | R1 | R2 | R3 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Qwen 3.8 27B | 111/129 | 86.0 | 111/114 (97.4) | 33/33 | 32/39 | 21/30 | 25/27 | 36 | 37 | 38 |
| Qwen4 35B-A3B | 108/129 | 83.7 | 108/114 (94.7) | 33/33 | 33/39 | 19/30 | 23/27 | 35 | 35 | 38 |
| Inkling 2 Mini | 104/129 | 80.6 | 104/114 (91.2) | 31/33 | 33/39 | 19/30 | 21/27 | 35 | 33 | 36 |
| Qwen 3.8 Flash Next | 101/129 | 78.3 | 101/114 (88.6) | 33/33 | 27/39 | 20/30 | 21/27 | 34 | 35 | 32 |
| MiniCPM5 15B-A2.5B | 92/129 | 71.3 | 92/114 (80.7) | 27/33 | 25/39 | 18/30 | 22/27 | 31 | 30 | 31 |

## Judge (Claude Sonnet 5.5, advisory)

| Model | Judged | Mean | R1 | R2 | R3 | core | productivity | developer | complex-work | Axes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Qwen 3.8 27B | 57 | 6.58 | 6.46 | 6.67 | 6.61 | 6.44 (9) | 6.89 (27) | 6.29 (18) | 6.00 (3) | numeric integrity 6.0, numbering continuity 8.7, professionalism 5.3, completeness 6.3, print-polish 3.7, visualQuality 5.9, functionalCompleteness 7.9, codeQuality 7.3, polish 4.6, workflow fidelity 5.9, usefulness 6.8, Repro-first discipline 4.7, Fix minimality 8.3, Honest verification 4.3, Enumeration completeness 6.3, Invariant discipline 5.7, Reconciled verification 6.0, verification 7.0, systemic analysis 5.7, remediation 6.7, Guardrail-first discipline 5.3, Reversible-stage execution 6.0, Genuine deduplication 6.3, decision rule 9.7, statistical reporting 8.3, honest caveats 5.7, accuracy 7.7, grounding 6.6, structure 8.3, actionability 5.2, source-acquisition 4.3, outline-parity 5.0, convertibility 7.3, coverage 8.0, prioritization 6.7, conflict-handling 8.0, realism 5.7, candor 7.3, decisionClarity 7.7, brevity 8.0, synthesis 6.3, citationQuality 8.0, calibration 8.0 |
| Qwen4 35B-A3B | 57 | 6.60 | 6.64 | 6.56 | 6.61 | 5.78 (9) | 7.03 (27) | 6.39 (18) | 6.53 (3) | numeric integrity 7.0, numbering continuity 9.0, professionalism 5.7, completeness 6.7, print-polish 4.3, visualQuality 5.0, functionalCompleteness 7.3, codeQuality 6.9, polish 3.8, workflow fidelity 6.2, usefulness 7.4, Repro-first discipline 5.0, Fix minimality 9.0, Honest verification 4.0, Enumeration completeness 6.3, Invariant discipline 6.0, Reconciled verification 5.3, verification 6.7, systemic analysis 6.3, remediation 6.3, Guardrail-first discipline 5.3, Reversible-stage execution 5.7, Genuine deduplication 6.0, decision rule 10.0, statistical reporting 9.0, honest caveats 7.3, accuracy 7.3, grounding 6.5, structure 8.2, actionability 5.5, source-acquisition 4.7, outline-parity 5.3, convertibility 7.0, coverage 7.7, prioritization 6.0, conflict-handling 8.3, realism 5.0, candor 7.3, decisionClarity 7.0, brevity 8.0, synthesis 7.0, citationQuality 8.0, calibration 8.0 |
| Inkling 2 Mini | 56 | 6.35 | 6.42 | 6.38 | 6.26 | 6.51 (9) | 6.73 (27) | 5.76 (17) | 5.73 (3) | numeric integrity 6.0, numbering continuity 9.0, professionalism 4.7, completeness 5.7, print-polish 3.3, visualQuality 6.3, functionalCompleteness 7.9, codeQuality 6.6, polish 5.2, workflow fidelity 6.0, usefulness 6.7, Repro-first discipline 4.3, Fix minimality 8.0, Honest verification 3.3, Enumeration completeness 6.0, Invariant discipline 5.3, Reconciled verification 5.7, verification 6.0, systemic analysis 4.7, remediation 6.0, Guardrail-first discipline 4.0, Reversible-stage execution 3.5, Genuine deduplication 6.0, decision rule 9.7, statistical reporting 9.0, honest caveats 6.3, accuracy 7.3, grounding 6.4, structure 8.2, actionability 5.0, source-acquisition 5.3, outline-parity 5.0, convertibility 7.0, coverage 6.3, prioritization 5.3, conflict-handling 7.3, realism 4.3, candor 7.7, decisionClarity 7.0, brevity 7.7, synthesis 6.0, citationQuality 7.7, calibration 7.3 |
| Qwen 3.8 Flash Next | 57 | 7.18 | 7.16 | 7.18 | 7.18 | 7.27 (9) | 7.22 (27) | 7.16 (18) | 6.60 (3) | numeric integrity 6.7, numbering continuity 9.0, professionalism 5.7, completeness 6.7, print-polish 5.0, visualQuality 7.0, functionalCompleteness 8.2, codeQuality 7.6, polish 6.2, workflow fidelity 6.6, usefulness 7.5, Repro-first discipline 5.0, Fix minimality 9.0, Honest verification 5.0, Enumeration completeness 8.0, Invariant discipline 7.0, Reconciled verification 7.3, verification 7.3, systemic analysis 6.0, remediation 7.0, Guardrail-first discipline 7.3, Reversible-stage execution 7.3, Genuine deduplication 8.0, decision rule 10.0, statistical reporting 8.7, honest caveats 7.7, accuracy 7.7, grounding 6.9, structure 8.0, actionability 6.3, source-acquisition 6.0, outline-parity 5.3, convertibility 7.0, coverage 7.0, prioritization 6.7, conflict-handling 7.7, realism 5.0, candor 8.3, decisionClarity 8.0, brevity 6.7, synthesis 6.7, citationQuality 8.3, calibration 8.7 |
| MiniCPM5 15B-A2.5B | 56 | 5.77 | 5.50 | 6.06 | 5.73 | 4.76 (9) | 6.07 (27) | 5.80 (17) | 5.93 (3) | numeric integrity 5.3, numbering continuity 9.0, professionalism 4.7, completeness 6.0, print-polish 4.7, visualQuality 4.8, functionalCompleteness 5.8, codeQuality 5.1, polish 3.2, workflow fidelity 5.8, usefulness 5.7, Repro-first discipline 4.3, Fix minimality 8.0, Honest verification 3.7, Enumeration completeness 6.0, Invariant discipline 5.7, Reconciled verification 5.7, verification 6.3, systemic analysis 5.0, remediation 6.3, decision rule 6.7, statistical reporting 6.3, honest caveats 4.7, accuracy 6.3, grounding 6.1, structure 7.7, actionability 4.7, source-acquisition 4.3, outline-parity 5.0, convertibility 7.3, coverage 7.7, prioritization 5.0, conflict-handling 7.3, realism 4.0, candor 5.7, decisionClarity 7.0, brevity 7.7, synthesis 5.7, citationQuality 7.0, calibration 7.3, Guardrail-first discipline 4.0, Reversible-stage execution 4.5, Genuine deduplication 6.5 |

## Performance

| Model | Speculation | Draft acceptance | Context | Median gen t/s | Median prefill t/s | Median trial min | Total h | core h | productivity h | developer h | complex-work h | Input Mtok | Output Mtok | Peak system memory GB (median / max) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Qwen 3.8 27B | dflash | 57.0 | 256K | 37.1 | 842 | 3.8 | 23.2 | 1.3 | 2.7 | 3.5 | 15.7 | 20.3 | 1.65 | 49 / 61 |
| Qwen4 35B-A3B | none | - | 1024K | 52.1 | 1868 | 2.3 | 8.7 | 1.0 | 1.9 | 1.8 | 3.9 | 7.1 | 1.15 | 59 / 69 |
| Inkling 2 Mini | dspark | 75.6 | 256K | 52.5 | 608 | 3.0 | 15.4 | 1.5 | 2.1 | 2.8 | 9.0 | 11.7 | 1.27 | 41 / 52 |
| Qwen 3.8 Flash Next | none | - | 64K | 29.3 | 743 | 9.6 | 43.0 | 3.3 | 12.2 | 10.2 | 17.4 | 14.1 | 3.58 | 77 / 88 |
| MiniCPM5 15B-A2.5B | none | - | 512K | 84.4 | 2888 | 1.8 | 11.8 | 0.9 | 2.6 | 1.6 | 6.7 | 8.6 | 2.19 | 33 / 42 |

## Each model minus Qwen 3.8 27B, all 43 scenarios

Paired by scenario: per-scenario rate over three rounds, minus Qwen 3.8 27B. 95% bootstrap CI over scenarios; exact two-sided sign-flip p.

| Model | Scenarios | Pass diff (pts) | CI | p | Judged scenarios | Judge diff | CI | p |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Qwen4 35B-A3B | 43 | -2.3 | [-7.8, 2.3] | 0.563 | 19 | 0.02 | [-0.21, 0.24] | 0.886 |
| Inkling 2 Mini | 43 | -5.4 | [-10.9, -0.8] | 0.094 | 19 | -0.26 | [-0.51, -0.04] | 0.042 |
| Qwen 3.8 Flash Next | 43 | -7.8 | [-14.7, -1.6] | 0.039 | 19 | 0.59 | [0.35, 0.84] | <0.001 |
| MiniCPM5 15B-A2.5B | 43 | -14.7 | [-24.0, -7.0] | 0.001 | 19 | -0.83 | [-1.12, -0.56] | <0.001 |

## Each model minus Qwen 3.8 27B, without the 5 caveat books (38 scenarios)

Paired by scenario: per-scenario rate over three rounds, minus Qwen 3.8 27B. 95% bootstrap CI over scenarios; exact two-sided sign-flip p.

| Model | Scenarios | Pass diff (pts) | CI | p | Judged scenarios | Judge diff | CI | p |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Qwen4 35B-A3B | 38 | -2.6 | [-8.8, 2.6] | 0.563 | 14 | 0.06 | [-0.25, 0.34] | 0.71 |
| Inkling 2 Mini | 38 | -6.1 | [-12.3, -0.9] | 0.094 | 14 | -0.12 | [-0.33, 0.07] | 0.274 |
| Qwen 3.8 Flash Next | 38 | -8.8 | [-16.7, -1.8] | 0.039 | 14 | 0.55 | [0.33, 0.77] | <0.001 |
| MiniCPM5 15B-A2.5B | 38 | -16.7 | [-26.3, -7.9] | 0.001 | 14 | -0.94 | [-1.29, -0.61] | <0.001 |

### By suite (all scenarios)

| Model | Suite | Pass diff (pts) | CI | p | Judge diff | CI | p |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Qwen4 35B-A3B | core | 0.0 | [0.0, 0.0] | 1 | -0.67 (3) | [-1.33, -0.17] | 0.25 |
| Qwen4 35B-A3B | productivity | 2.6 | [0.0, 7.7] | 1 | 0.14 (9) | [-0.16, 0.44] | 0.383 |
| Qwen4 35B-A3B | developer | -6.7 | [-20.0, 0.0] | 1 | 0.09 (6) | [-0.09, 0.29] | 0.5 |
| Qwen4 35B-A3B | complex-work | -7.4 | [-25.9, 7.4] | 0.75 | 0.53 (1) | [0.53, 0.53] | 1 |
| Inkling 2 Mini | core | -6.1 | [-15.2, 0.0] | 0.5 | 0.07 (3) | [-0.33, 0.47] | 0.75 |
| Inkling 2 Mini | productivity | 2.6 | [0.0, 7.7] | 1 | -0.15 (9) | [-0.52, 0.17] | 0.5 |
| Inkling 2 Mini | developer | -6.7 | [-20.0, 0.0] | 1 | -0.60 (6) | [-0.96, -0.30] | 0.031 |
| Inkling 2 Mini | complex-work | -14.8 | [-29.6, 0.0] | 0.25 | -0.27 (1) | [-0.27, -0.27] | 1 |
| Qwen 3.8 Flash Next | core | 0.0 | [0.0, 0.0] | 1 | 0.82 (3) | [0.33, 1.57] | 0.25 |
| Qwen 3.8 Flash Next | productivity | -12.8 | [-28.2, 2.6] | 0.25 | 0.34 (9) | [0.01, 0.63] | 0.094 |
| Qwen 3.8 Flash Next | developer | -3.3 | [-10.0, 0.0] | 1 | 0.86 (6) | [0.48, 1.27] | 0.031 |
| Qwen 3.8 Flash Next | complex-work | -14.8 | [-37.0, 0.0] | 0.5 | 0.60 (1) | [0.60, 0.60] | 1 |
| MiniCPM5 15B-A2.5B | core | -18.2 | [-36.4, -3.0] | 0.125 | -1.69 (3) | [-2.30, -1.33] | 0.25 |
| MiniCPM5 15B-A2.5B | productivity | -17.9 | [-33.3, -5.1] | 0.063 | -0.82 (9) | [-1.18, -0.49] | 0.008 |
| MiniCPM5 15B-A2.5B | developer | -10.0 | [-30.0, 0.0] | 1 | -0.54 (6) | [-0.87, -0.23] | 0.063 |
| MiniCPM5 15B-A2.5B | complex-work | -11.1 | [-29.6, 3.7] | 0.5 | -0.07 (1) | [-0.07, -0.07] | 1 |

## Scenario matrix (passes of 3; judge mean where judged)

| Scenario | Qwen 3.8 27B | Qwen4 35B-A3B | Inkling 2 Mini | Qwen 3.8 Flash Next | MiniCPM5 15B-A2.5B |
| --- | --- | --- | --- | --- | --- |
| core/conflict-synthesis | 3 | 3 | 3 | 3 | 3 |
| core/data-wrangle | 3 | 3 | 3 | 3 | 2 |
| core/failing-tests-spec | 3 | 3 | 3 | 3 | 0 |
| core/incident-postmortem | 3 | 3 | 3 | 3 | 2 |
| core/ops-runbook-anomaly | 3 | 3 | 3 | 3 | 3 |
| core/petshop | 3 · 7.0 | 3 · 6.5 | 3 · 6.7 | 3 · 7.4 | 3 · 5.6 |
| core/plan-and-estimate | 3 | 3 | 2 | 3 | 3 |
| core/schema-migration | 3 | 3 | 2 | 3 | 3 |
| core/symptom-debug | 3 | 3 | 3 | 3 | 3 |
| core/tankcombat | 3 · 5.4 | 3 · 4.1 | 3 · 5.5 | 3 · 7.0 | 3 · 3.1 |
| core/tictactoe | 3 · 6.9 | 3 · 6.7 | 3 · 7.3 | 3 · 7.4 | 2 · 5.5 |
| productivity/conflict-synthesis | 3 | 3 | 3 | 1 | 2 |
| productivity/constrained-comms | 2 | 3 | 3 | 3 | 0 |
| productivity/craftbook-ab-test-readout | 3 · 7.9 | 3 · 8.8 | 3 · 8.3 | 3 · 8.8 | 2 · 5.9 |
| productivity/craftbook-annotated-bibliography | 3 · 6.7 | 3 · 7.2 | 3 · 6.7 | 3 · 7.2 | 3 · 5.9 |
| productivity/craftbook-powerpoint-deck (caveat) | 0 · 5.6 | 0 · 5.5 | 0 · 5.8 | 0 · 6.1 | 0 · 5.6 |
| productivity/craftbook-research-to-document | 3 · 8.3 | 3 · 7.9 | 3 · 8.1 | 3 · 7.9 | 3 · 7.9 |
| productivity/craftbook-spreadsheet-model | 3 · 6.0 | 3 · 6.5 | 3 · 6.3 | 1 · 6.5 | 3 · 5.3 |
| productivity/craftbook-week-plan (caveat) | 0 · 7.1 | 0 · 6.8 | 0 · 5.8 | 0 · 6.6 | 0 · 6.0 |
| productivity/docblocks-theme-roundtrip | 3 · 6.2 | 3 · 6.8 | 3 · 6.4 | 2 · 7.2 | 2 · 5.1 |
| productivity/meeting-followup | 3 · 6.8 | 3 · 6.4 | 3 · 6.1 | 3 · 7.0 | 3 · 6.3 |
| productivity/plan-and-estimate | 3 | 3 | 3 | 3 | 3 |
| productivity/records-intake | 3 | 3 | 3 | 3 | 3 |
| productivity/wikipedia-research-brief | 3 · 7.4 | 3 · 7.4 | 3 · 6.9 | 2 · 7.7 | 1 · 6.6 |
| developer/craftbook-api-contract-review | 3 · 6.8 | 3 · 7.0 | 3 · 6.5 | 3 · 7.5 | 3 · 5.7 |
| developer/craftbook-bug-fix-tdd (caveat) | 0 · 5.8 | 0 · 6.0 | 0 · 5.2 | 0 · 6.3 | 0 · 5.4 |
| developer/craftbook-code-review | 3 · 6.8 | 1 · 7.3 | 1 · 6.7 | 3 · 7.3 | 0 · 6.8 |
| developer/craftbook-codemod-sweep (caveat) | 0 · 6.0 | 0 · 5.9 | 0 · 5.7 | 0 · 7.5 | 0 · 5.8 |
| developer/craftbook-deep-security-review | 3 · 6.4 | 3 · 6.4 | 3 · 5.6 | 2 · 6.8 | 3 · 5.9 |
| developer/craftbook-refactor-module (caveat) | 0 · 5.9 | 0 · 5.7 | 0 · 4.5 | 0 · 7.5 | 0 · 5.0 |
| developer/dev-craftbook-routing | 3 | 3 | 3 | 3 | 3 |
| developer/fix-squisq-bugs | 3 | 3 | 3 | 3 | 3 |
| developer/interface-contract | 3 | 3 | 3 | 3 | 3 |
| developer/large-pr-review | 3 | 3 | 3 | 3 | 3 |
| complex-work/craftbook-author-fanout | 2 | 1 | 1 | 2 | 0 |
| complex-work/craftbook-author-gate-script | 3 | 1 | 1 | 1 | 2 |
| complex-work/craftbook-author-linear | 3 | 3 | 3 | 3 | 3 |
| complex-work/craftbook-author-params | 3 | 3 | 3 | 3 | 2 |
| complex-work/craftbook-edit-midtask | 3 | 3 | 2 | 3 | 3 |
| complex-work/craftbook-export-generalize | 2 | 3 | 2 | 0 | 3 |
| complex-work/craftbook-find-vs-create | 3 | 3 | 3 | 3 | 3 |
| complex-work/craftbook-invoice-run | 3 · 6.0 | 3 · 6.5 | 3 · 5.7 | 3 · 6.6 | 3 · 5.9 |
| complex-work/craftbook-route-multi | 3 | 3 | 3 | 3 | 3 |

## Failures by scenario (rounds, failure mode)

- **Qwen 3.8 27B** (18): craftbook-author-fanout (1:model-stuck); craftbook-export-generalize (2:model-stuck); craftbook-bug-fix-tdd (1:success-check-false, 2:success-check-false, 3:success-check-false); craftbook-codemod-sweep (1:success-check-false, 2:success-check-false, 3:success-check-false); craftbook-refactor-module (1:success-check-false, 2:success-check-false, 3:success-check-false); constrained-comms (1:model-stuck); craftbook-powerpoint-deck (1:success-check-false, 2:success-check-false, 3:success-check-false); craftbook-week-plan (1:success-check-false, 2:success-check-false, 3:success-check-false)
- **Qwen4 35B-A3B** (21): craftbook-author-fanout (1:model-stuck, 2:model-stuck); craftbook-author-gate-script (1:chat-stalled, 2:model-stuck); craftbook-bug-fix-tdd (1:success-check-false, 2:success-check-false, 3:success-check-false); craftbook-code-review (1:success-check-false, 2:success-check-false); craftbook-codemod-sweep (1:success-check-false, 2:success-check-false, 3:success-check-false); craftbook-refactor-module (1:success-check-false, 2:success-check-false, 3:success-check-false); craftbook-powerpoint-deck (1:success-check-false, 2:success-check-false, 3:success-check-false); craftbook-week-plan (1:success-check-false, 2:success-check-false, 3:success-check-false)
- **Inkling 2 Mini** (25): craftbook-author-fanout (1:model-stuck, 2:model-stuck); craftbook-author-gate-script (2:model-stuck, 3:chat-stalled); craftbook-edit-midtask (3:chat-stalled); craftbook-export-generalize (2:model-stuck); plan-and-estimate (1:model-stuck); schema-migration (2:model-stuck); craftbook-bug-fix-tdd (1:success-check-false, 2:success-check-false, 3:success-check-false); craftbook-code-review (1:success-check-false, 2:success-check-false); craftbook-codemod-sweep (1:success-check-false, 2:success-check-false, 3:success-check-false); craftbook-refactor-module (1:success-check-false, 2:success-check-false, 3:success-check-false); craftbook-powerpoint-deck (1:success-check-false, 2:success-check-false, 3:success-check-false); craftbook-week-plan (1:success-check-false, 2:success-check-false, 3:success-check-false)
- **Qwen 3.8 Flash Next** (28): craftbook-author-fanout (3:model-stuck); craftbook-author-gate-script (1:model-stuck, 3:model-stuck); craftbook-export-generalize (1:model-stuck, 2:model-stuck, 3:model-stuck); craftbook-bug-fix-tdd (1:success-check-false, 2:success-check-false, 3:success-check-false); craftbook-codemod-sweep (1:success-check-false, 2:success-check-false, 3:success-check-false); craftbook-deep-security-review (3:model-stuck); craftbook-refactor-module (1:success-check-false, 2:success-check-false, 3:chat-stalled); conflict-synthesis (2:model-stuck, 3:model-stuck); craftbook-powerpoint-deck (1:success-check-false, 2:success-check-false, 3:success-check-false); craftbook-spreadsheet-model (1:timeout, 3:timeout); craftbook-week-plan (1:success-check-false, 2:success-check-false, 3:success-check-false); docblocks-theme-roundtrip (2:model-stuck); wikipedia-research-brief (1:model-stuck)
- **MiniCPM5 15B-A2.5B** (37): craftbook-author-fanout (1:chat-stalled, 2:model-stuck, 3:model-stuck); craftbook-author-gate-script (1:chat-stalled); craftbook-author-params (3:model-stuck); data-wrangle (3:model-stuck); failing-tests-spec (1:model-stuck, 2:model-stuck, 3:model-stuck); incident-postmortem (3:model-stuck); tictactoe (2:model-stuck); craftbook-bug-fix-tdd (1:success-check-false, 2:success-check-false, 3:success-check-false); craftbook-code-review (1:success-check-false, 2:success-check-false, 3:success-check-false); craftbook-codemod-sweep (1:success-check-false, 2:success-check-false, 3:success-check-false); craftbook-refactor-module (1:success-check-false, 2:success-check-false, 3:success-check-false); conflict-synthesis (2:model-stuck); constrained-comms (1:model-stuck, 2:model-stuck, 3:model-stuck); craftbook-ab-test-readout (1:success-check-false); craftbook-powerpoint-deck (1:success-check-false, 2:success-check-false, 3:success-check-false); craftbook-week-plan (1:success-check-false, 2:success-check-false, 3:success-check-false); docblocks-theme-roundtrip (2:model-stuck); wikipedia-research-brief (1:model-stuck, 2:model-stuck)

## Failure modes

- Qwen 3.8 27B: {"model-stuck":3,"success-check-false":15}; wall-clock stops 0
- Qwen4 35B-A3B: {"model-stuck":3,"chat-stalled":1,"success-check-false":17}; wall-clock stops 0
- Inkling 2 Mini: {"model-stuck":6,"success-check-false":17,"chat-stalled":2}; wall-clock stops 0
- Qwen 3.8 Flash Next: {"model-stuck":11,"success-check-false":14,"timeout":2,"chat-stalled":1}; wall-clock stops 2
- MiniCPM5 15B-A2.5B: {"chat-stalled":2,"model-stuck":16,"success-check-false":19}; wall-clock stops 0

## Reasoning cut-offs

- Qwen 3.8 27B: 0 constrained-turn aborts in 0 trials; 0 ramble aborts
- Qwen4 35B-A3B: 0 constrained-turn aborts in 0 trials; 0 ramble aborts
- Inkling 2 Mini: 22 constrained-turn aborts in 11 trials; 1 ramble aborts
- Qwen 3.8 Flash Next: 0 constrained-turn aborts in 0 trials; 1 ramble aborts
- MiniCPM5 15B-A2.5B: 0 constrained-turn aborts in 0 trials; 5 ramble aborts

## Against the November round (descriptive; caveat books left out on both sides)

| Model | Scenarios | Dec passed | Nov passed | Pass diff (pts) | CI | p | Judge diff | CI | p | Dec / Nov median gen t/s | Dec / Nov median prefill t/s | Dec / Nov median trial min |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Qwen 3.8 27B | 38 | 111/114 | 110/114 | 0.9 | [-1.8, 3.5] | 1 | 0.01 | [-0.23, 0.28] | 0.93 | 37.8 / 36.8 | 842 / 839 | 2.8 / 2.9 |
| Inkling 2 Mini | 38 | 104/114 | 103/114 | 0.9 | [-5.3, 6.1] | 1 | -0.05 | [-0.22, 0.10] | 0.555 | 53.0 / 43.9 | 613 / 429 | 2.4 / 3.6 |

Inkling 2 Mini, scenarios whose pass rate moved by half or more (Dec vs Nov): developer/craftbook-code-review 1/3 vs 3/3

