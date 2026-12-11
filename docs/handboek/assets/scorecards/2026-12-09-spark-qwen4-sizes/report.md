# Qwen4 35B-A3B at five quantizations on a DGX Spark

December 9–10, 2026. Native 0.1.66 (llama.cpp v1.1.1, build 12977) on CUDA 13.0, NVIDIA GB10.
Five builds of the same model ran the four scorecard task sets (43 scenarios) three times
each at their catalog settings: 645 trials. Claude Sonnet 5.5 reviewed every deliverable a
rubric covers. Tables: [results.md](results.md). Setup: [PLAN.md](PLAN.md).

| Arm | Source | Download | Resident weights | Speculation |
|---|---|---|---|---|
| Q2 | unsloth UD-Q2_K_XL | 27.7 GB | 14.6 GiB | MTP, built-in head, 2 drafted |
| Q3 | unsloth UD-Q3_K_XL | 30.9 GB | 17.6 GiB | MTP, built-in head, 2 drafted |
| Q4 (catalog) | ggml-org Q4_K_M | 32.9 GB + 1.1 GB drafter | 19.9 GiB | MTP, ggml-org Q4_0 sidecar, 2 drafted |
| Q4 unsloth (eval only) | unsloth UD-Q4_K_XL | 36.2 GB | 22.5 GiB | MTP, built-in head, 2 drafted |
| Q8 | ggml-org Q8_0 | 49.0 GB + 1.1 GB drafter | 34.9 GiB | MTP, ggml-org Q4_0 sidecar, 2 drafted |

Every build carries the same 20B n-gram table (11 GB), which llama.cpp reads from disk as
needed, so resident weights are well below the download. Every trial's engine log shows MTP
with the drafter its entry names, a 262,144-token context and one slot.

## Results

| | Q4 (catalog) | Q2 | Q3 | Q4 unsloth | Q8 |
|---|---|---|---|---|---|
| Passed (of 129) | 125 | 123 | 124 | 122 | 125 |
| Passes by round | 41, 41, 43 | 40, 41, 42 | 42, 41, 41 | 41, 39, 42 | 43, 41, 41 |
| Review mean (19 scenarios) | 6.94 (57) | 6.88 (57) | 6.81 (57) | 6.85 (57) | 6.77 (57) |
| Decode, median | 78.3 t/s | 92.8 t/s | 86.4 t/s | 82.5 t/s | 65.7 t/s |
| Prompt reading, median | 1,694 t/s | 1,691 t/s | 1,690 t/s | 1,601 t/s | 1,328 t/s |
| Drafted tokens accepted | 65% | 77% | 78% | 78% | 63% |
| Median trial | 1.4 min | 1.3 min | 1.3 min | 1.4 min | 1.7 min |
| All trials | 5.2 h | 5.3 h | 5.0 h | 6.1 h | 6.4 h |
| Machine memory at peak, median / max | 40 / 51 GB | 34 / 46 GB | 37 / 49 GB | 42 / 53 GB | 54 / 66 GB |

Each arm against the catalog Q4, paired by scenario (95% bootstrap interval over scenarios;
exact sign-flip p; speed and time are geometric means of per-scenario ratios):

| Arm | Pass rate, 43 scenarios | p | Review, 19 scenarios | p | Decode speed | Trial time |
|---|---|---|---|---|---|---|
| Q2 | −1.6 pts [−6.2, 3.1] | 1 | −0.06 [−0.19, 0.06] | 0.36 | +19% [18, 20] | −1% [−9, 9] |
| Q3 | −0.8 [−4.7, 3.9] | 1 | −0.13 [−0.22, −0.04] | 0.02 | +11% [10, 12] | −4% [−9, 2] |
| Q4 unsloth | −2.3 [−7.0, 2.3] | 0.56 | −0.09 [−0.29, 0.12] | 0.43 | +6% [5, 7] | +1% [−6, 11] |
| Q8 | 0.0 [−3.1, 3.9] | 1 | −0.13 [−0.26, −0.01] | 0.07 | −15% [−15, −15] | +22% [16, 30] |

Four arms are compared with one reference, so the Bonferroni threshold is 0.0125. No
difference in pass rate or review clears it.

## What it means

**Quantization from Q8 down to Q2 made no measurable difference to the work.** The pass rate
moved by at most three trials in 129, and no review difference clears the threshold. The one
nominal review signal, Q3 at −0.13, sits beside Q8 at −0.13, so more bits did not review
better. The suites are near their ceiling for this model (95–97%), so a small loss could
hide in the pass rate. The reviews are the finer measure, and they show none either.

**Smaller is faster and lighter.** Decoding paired by scenario: Q2 19% faster than the Q4,
Q3 11%, Q8 15% slower. Q8 also reads prompts slower (1,328 against about 1,690 tokens a
second), so its trials took 22% longer. Q2's faster decoding did not shorten its trials.
It read and wrote about 12% more tokens (6.2M and 0.99M against 5.5M and 0.89M), so its
trials ran as long as the Q4's. Resident weights run from 14.6 GiB (Q2) to 34.9 GiB (Q8). The
whole machine's peak memory follows, at medians from 34 to 54 GB.

**unsloth's UD-Q4_K_XL is not a better Q4.** It passed three fewer and reviewed 0.09
lower than ggml-org's Q4_K_M. Neither difference is significant. It is 3.3 GB larger to
download and 2.5 GiB larger in memory. Its built-in MTP head is accepted more often than
ggml-org's sidecar (78% against 65%), which buys 6% faster decoding, but its trials took as
long. It spent 3.2 hours on complex workflows against the Q4's 2.3 hours. The catalog Q4
stays.

**MTP pays on every build.** unsloth's builds carry their own MTP head, and ggml-org's use
its Q4_0 sidecar. The unsloth head is accepted more often (77–78% against 63–65%). In the
setup bench, two drafted tokens gave 1.5–1.8x decoding at short context and about 1.5x at long
context on every build. The December 4 round ran the same Q4 without a drafter at 52.1
tokens a second, over 8.7 hours. Here it decoded at 78.3 over 5.2 hours, but grading and the
harness changed between the rounds, so that comparison is descriptive.

## Failures

26 of 645 trials failed: 4 to 7 per arm. Every failure was checked against its evidence,
and none is a grader defect, so no verdict was corrected.

- **Authoring craftbooks (14).**
  - author-fanout failed on every arm, 7 in all. The book each model wrote names a
    "fanout" step but declares no fan-out, only prose saying it fans out.
    - The harness classed one of them (Q4 unsloth, round 1) as infrastructure. The reason
      was a gate that could not be evaluated, but that gate was the model's own: it named
      a file by an unresolvable `{{store.slug}}`. It counts as the model's failure here.
  - author-gate-script failed 5 times (Q2 2, Q3 1, Q4 unsloth 2, Q4 0, Q8 0).
    - In four trials, the model's gate script could not run because it imported checks
      the SDK does not export (`defineScript`, `gateChecks`, `requireFile`). The runtime
      paused the task and told the session that launched it, as designed. The model then
      messaged teammates and re-ran the book with the same import.
    - In the fifth trial, the script ran, but the gate rejected its result four times and
      paused the task.
  - author-linear failed twice, both on the catalog Q4.
- **powerpoint-deck citations (6, every arm).** Each failing deck cites the brief on every
  figure, but as "Source: source/brief.md" or "[source: …]".
  - The book's contract asks for `(source: path)`. Gezel's citation reader counts only that
    form, a backticked path or a link.
  - The runtime let these decks through: since December 5, a criterion made only of
    citation checks is advisory. The eval still requires it.
  - Either the reader should accept the bare forms, or the gate should ask for the
    parenthesized one.
- **Single scenarios.**
  - Q2: conflict-synthesis twice, each time an invented budget figure.
  - Q3 and Q4 unsloth: one wikipedia-research-brief each, an unhedged "first programmer"
    claim.
  - Q4 unsloth: one plan-and-estimate, a missing dependency.
  - Q8: one meeting-followup, a stale proposal kept.
  - Q2's repeated invented figure is the only failure that looks tied to fewer bits. Two
    trials are too few to call it.

## Reviews

Claude Sonnet 5.5 reviewed 57 trials per arm:

- **Artifact reviews (48 per arm).** The round's judge sweep covered 16 scenarios' deliverables
  on their rubrics, three rounds each.
  - One call failed during the sweep. The sweep logs a failed call as "no artifact", so it
    was found only when its trial lacked a review. A re-run of round 1's sweep judged that
    trial alone.
- **Work-record reviews (9 per arm).** bug-fix-tdd, codemod-sweep and refactor-module run as
  outcome tasks, so the model never sees the recipe or the notes its rubric reviews
  (fix-notes.md, verification.md, change-notes.md), and the sweep had nothing to judge.
  - `scripts/judge-work-record.mts` builds each trial's record:
    - every tool call, test run and edit from the project's History, in order;
    - the final change against the seeded files;
    - the notes the model did write.
  - Claude Sonnet 5.5 scored the book's own rubric axes on that record. A note in the
    prompt says the recipe and its notes were not asked for.
  - These reviews average higher than the artifact reviews (7.0–7.4 against 6.7–6.9). They
    are a different measure, and the per-arm table keeps them apart.

## Follow-ups

- Point the three code-change books' rubrics at the work record, or have the harness build
  it, so future rounds review them in the sweep.
- Have the judge sweep report a failed call as a failure, not as a missing artifact.
- Class a gate configuration error in a book the model wrote as the model's failure, as the
  harness already does for a gate script the model wrote.
- Settle the citation form between the runtime and the eval (see Failures).
- Catalog: the Q2, Q3 and Q8 entries are ready to publish as tested here. The unsloth Q4
  entry exists only in this run's catalog copy and should not ship.
