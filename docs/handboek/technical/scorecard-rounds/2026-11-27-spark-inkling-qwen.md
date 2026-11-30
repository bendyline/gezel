---
title: November 27–29 DGX Spark, Inkling 2 Mini against Qwen 3.8 27B
runs:
  - 2026-11-27-spark-inkling-qwen
---

This round compared a new model, Thinking Machines Lab's Inkling 2 Mini,
with Qwen 3.8 27B, the strongest model we run on this machine. Both ran on
a DGX Spark (NVIDIA GB10, Linux) with native 0.1.65 (llama.cpp v1.1.0 on
CUDA), each with its own drafter for speculative decoding. Each ran every
scenario in the four task sets three times: **258 trials**.

**Qwen is still ahead, by a margin too small to call certain.** Qwen passed
124 of 129 and Inkling 116. Claude Sonnet 5.5 reviewed 114 artifacts, and
the means were 6.61 for Qwen and 6.41 for Inkling. Neither difference is
significant over all scenarios. The task sets tell a clearer story. The two
models tie on general capability and on office and knowledge work, and
Inkling's games were reviewed higher. Inkling fell behind on complex
workflows, passing 18 of 27 to Qwen's 26: each of those failures was the
model looping on a recipe or stalling, never a crash. All six
reviewed engineering tasks also scored lower for Inkling, by 0.88 points
on average.

**Inkling writes faster but reads slower.** It wrote 43.7 tokens a second
to Qwen's 37.0, but read prompts at half Qwen's speed (421 against 832). So
it was not faster in practice. On three of the four task sets it took 11.2
hours to Qwen's 8.6.

Read Inkling's rows with two things in mind. The test harness ran it with
a larger working batch than its catalog setting, which uses more memory but
barely changes speed. And its first core and office runs were repeated
after a Gezel fix to how it reasons before a single tool call, so that all
of its trials ran the same code. Memory is left out because this machine's
shared memory is invisible to the measurement.

Download the [scorecard data](../../assets/scorecards/2026-11-27-spark-inkling-qwen/scorecard.json),
[full results with judging and performance](../../assets/scorecards/2026-11-27-spark-inkling-qwen/scorecard-details.json),
[paired analysis](../../assets/scorecards/2026-11-27-spark-inkling-qwen/paired-analysis.json),
[reviewed report](../../assets/scorecards/2026-11-27-spark-inkling-qwen/report.md),
and [all trials](../../assets/scorecards/2026-11-27-spark-inkling-qwen/trials.csv).
[Download notes](../../assets/scorecards/2026-11-27-spark-inkling-qwen/README.md)
explain the design, the checks and how to reproduce the data.
