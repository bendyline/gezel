---
title: December 9–10 DGX Spark, Qwen4 35B-A3B at five sizes
runs:
  - 2026-12-09-spark-qwen4-sizes
---

This round asked how much Qwen4 35B-A3B loses when it is squeezed smaller. Five
builds of the same model ran the same work on a DGX Spark (NVIDIA GB10, Linux)
with native 0.1.66 (llama.cpp v1.1.1 on CUDA):

- unsloth's 2-bit and 3-bit builds;
- the catalog's 4-bit build from ggml-org;
- unsloth's 4-bit build, for comparison (it is not in the catalog);
- ggml-org's 8-bit build.

Each build ran every scenario in the four task sets three times at its catalog
settings, all with MTP speculation: **645 trials**.

**Size made no measurable difference to the work.** The 4-bit build passed 125
of 129, the 2-bit 123, the 3-bit 124, unsloth's 4-bit 122 and the 8-bit 125.
Claude Sonnet 5.5 reviewed their work within 0.17 points of each other (6.77 to
6.94), and the 8-bit was not reviewed higher than the 4-bit. None of the
differences is large enough to call. These task sets are close to their ceiling
for this model, so a small loss could hide in the pass rate. The reviews are the
finer measure, and they show none either.

**Smaller is faster and lighter.** Paired scenario by scenario, the 2-bit build
writes 19% faster than the 4-bit, the 3-bit 11% faster, and the 8-bit 15%
slower. The model's weights take 15.7 GB of memory at 2 bits, 18.9 at 3, 21.4 at
4 and 37.5 at 8. The 8-bit's trials took 22% longer. The 2-bit's trials took as
long as the 4-bit's, because it wrote and read about an eighth more along the way.

**unsloth's 4-bit build is not a better 4-bit.** It passed three fewer trials
and was reviewed a little lower than the catalog's. Neither gap is significant.
It is larger to download and holds 2.7 GB more memory, so the catalog keeps
ggml-org's build.

**Every build drafted with MTP**, which made writing 1.5 to 1.8 times faster in
the setup tests. The catalog's 4-bit build finished all its work in 5.2 hours here,
against 8.7 hours without a drafter in the [December 4 round](2026-12-04-spark-native-0-1-66.md).
The grading changed between the two rounds, so that comparison is only a rough
guide.

Of 26 failed trials, most were in writing craftbooks that fan out or carry a
gate script, the same weak spot as before, and every build had some. Six were
slide decks that cited their source on every slide, but not in the form the
check reads. Nothing was regraded, repeated or set aside. Three engineering
books run as a single outcome and leave no notes to review, so Claude reviewed
each one's record of tool calls, test runs and edits instead. Memory is left
out of the table because this machine's shared memory is invisible to the
per-process measurement. The download notes give each build's memory.

Download the [scorecard data](../../assets/scorecards/2026-12-09-spark-qwen4-sizes/scorecard.json),
[full results with judging and performance](../../assets/scorecards/2026-12-09-spark-qwen4-sizes/scorecard-details.json),
[paired analysis](../../assets/scorecards/2026-12-09-spark-qwen4-sizes/paired-analysis.json),
[work-record reviews](../../assets/scorecards/2026-12-09-spark-qwen4-sizes/judging/work-record-reviews.json),
[reviewed report](../../assets/scorecards/2026-12-09-spark-qwen4-sizes/report.md),
and [all trials](../../assets/scorecards/2026-12-09-spark-qwen4-sizes/trials.csv).
[Download notes](../../assets/scorecards/2026-12-09-spark-qwen4-sizes/README.md)
explain the design, the checks and how to reproduce the data.
