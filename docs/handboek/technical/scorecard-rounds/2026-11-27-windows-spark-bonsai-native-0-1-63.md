---
title: Spark-X2.6 4B and Ternary Bonsai 2.5 27B on a 12 GB laptop GPU
runs:
  - 2026-11-27-windows-spark-bonsai-native-0-1-63
---

> **These results are not directly comparable with the November small-model round** (`2026-11-11-windows-small-outcome-bare`). The laptop, suites, repetitions, task strategy and reviewer are the same, but the stack is newer: Gezel built from `f3e73d23` instead of `7e7fb07c`, native 0.1.63 with llama.cpp v1.0.0 instead of native 0.1.62, and the catalog from a local Gilde checkout at `58019bd1b`, because neither model is in a Gilde release yet. A Gemma 4 E4B run on this stack is planned to show how much the stack alone changed results.

Two models ran every scenario in core, productivity, developer and complex work three times on the same Windows laptop with an NVIDIA RTX 5070 Ti Laptop GPU (12 GB): 258 attempts, one at a time, from November 27 to December 1. Every attempt used the `auto` task strategy. **196 attempts passed**, 61 failed their tasks, and one was excluded for infrastructure: a Bonsai attempt whose sandbox was unavailable.

| Model | Core | Productivity | Developer | Complex work | **Total** |
|---|---:|---:|---:|---:|---:|
| Ternary Bonsai 2.5 27B (partly on the CPU) | 31/33 | 31/39 | 18/30 | 19/27 | **99/129** |
| Spark-X2.6 4B | 24/33 | 32/39 | 24/30 | 17/27 | **97/129** |

**The two models finished two passes apart, with different strengths.** Bonsai passed 31 of 33 core attempts and led on complex work. Spark led on productivity and developer tasks. Spark's losses clustered in core data and debugging work (data-wrangle 0/3, failing-tests-spec 1/3, incident-postmortem 1/3) and the PowerPoint deck (0/3). Bonsai's clustered in the developer craftbooks that make repeated edits (codemod-sweep 0/3, refactor-module 1/3, bug-fix-tdd 1/3) and in authoring a fanout craftbook (0/3). Neither passed a constrained-comms attempt.

**For context only:** on November's older stack, Qwen 3.5 9B passed 97 of 129 attempts and Gemma 4 E4B passed 92. Only Ornith 1.5 9B (106) passed more than both models do here, and Gemma 4 12B (98) fell between them. Both models also passed more complex-work attempts than any November model except Ornith (22 of 27). Spark is a 4B model, so its total is notable, but a newer Gezel and llama.cpp may account for part of the difference. The planned Gemma 4 E4B run measures how much.

**Spark ran entirely on the GPU. Bonsai did not fit.** Spark got a 166,912-token context, used at most 9,176 MiB of graphics memory, and generated a median of 86 tokens/s. Bonsai ran at the 65,536-token floor with f16 KV cache, and in every attempt the planner put 30 of its 65 dense feed-forward blocks on the CPU. It still used up to 11,818 of the card's 12,227 MiB. With drafting from its own multi-token-prediction head it generated 10.8–22.2 tokens/s (median 15.4). Of its 29 model failures, 8 were stopped by the time limit, 7 of them after the harness had extended the limit because the work was still advancing. Spark had 2 such stops in 32 failures. Bonsai's results are probably understated and are not a measure of the model on a GPU that holds it. Its offload plan came from the planner as built from `f3e73d23`. The next commit, `f6fe5ac2`, changed how the planner counts KV cache for hybrid-attention models like Bonsai, and was not in the daemon that ran here.

Every attempt ran plugged in under G-Helper Turbo, with the GPU limited to about 77 W, so speeds form a single period. AC power dropped for eight seconds once, inside a 142-minute Bonsai complex-work attempt. That attempt stays in the record, flagged. No attempt overlaps Modern Standby or sleep.

**Claude Sonnet 5.5 reviewed every deliverable** after the sweep, through the Claude CLI, with the same rubrics as November. Of the 114 attempts whose task has a review rubric, 112 were reviewed and 2 produced no deliverable, both Bonsai attempts the time limit stopped. The other 144 attempts have no qualitative rubric. The reviewer saw the task and up to 20 KiB of the deliverable, but not the model or whether the attempt passed. Bonsai's pooled review mean was 6.3 of 10 over 55 reviews, and Spark's was 5.7 over 57. Reviews are advisory, kept separate by rubric, and never change pass/fail.

Speeds are medians of each attempt's rate, taken from the engine's own timings, and exclude tool time. Memory is reported as two separate peaks that must not be added: the daemon and engine in system memory, and the model on the graphics card. Both models' weights, and Bonsai's vision projector, match their catalog entries at Gilde `58019bd1b` byte for byte.

Download the [scorecard data](../../assets/scorecards/2026-11-27-windows-spark-bonsai-native-0-1-63/scorecard.json), [every attempt with its review, speeds and memory](../../assets/scorecards/2026-11-27-windows-spark-bonsai-native-0-1-63/scorecard-details.json), or the [same attempts as a spreadsheet](../../assets/scorecards/2026-11-27-windows-spark-bonsai-native-0-1-63/trials.csv). The [download notes](../../assets/scorecards/2026-11-27-windows-spark-bonsai-native-0-1-63/README.md) list what matches November and what does not, and explain the exclusions, the reviews, and how to regenerate the export.
