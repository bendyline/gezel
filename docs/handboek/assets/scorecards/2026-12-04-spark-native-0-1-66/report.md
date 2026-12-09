# Five-model scorecard on native 0.1.66 (llama.cpp v1.1.1)

2026-12-09. DGX Spark (GB10, 121 GB unified memory). Four scorecard suites (core,
productivity, developer, complex-work: 43 scenarios), three rounds, one trial per scenario
per round, so 129 trials per model and 645 in all. Every model ran at its catalog defaults on
CUDA through gezel's llama.cpp provider. Claude Sonnet 5.5 judged every round. The run took
2026-12-04 20:48 to 2026-12-09 04:08, with one power outage on Dec 8 (see "Run integrity").

The plan, the catalog copy and the grading decision are in `PLAN.md`. Every number below
comes from `analyze.mjs`, which writes `results.md` (all tables, the full scenario matrix
and every failure) and `results.json`.

| Model | Catalog id | Weights | Speculation | Context |
|---|---|---|---|---|
| Qwen 3.8 27B | `qwen3.8-27b-q4` 1.0.7 | Q4 | DFlash2 drafter | 256K |
| Qwen4 35B-A3B | `qwen4-35b-a3b-q4` 1.0.0 (corrected entry) | Q4 | none | 1M |
| Inkling 2 Mini | `inkling2-mini-26b-nvfp4` 1.0.0 | NVFP4 | DSpark drafter | 256K |
| Qwen 3.8 Flash Next | `qwen3.8-flash-next-iq4` 1.1.2 | IQ4_XS, 93.7 GB | none | 64K (catalog) |
| MiniCPM5 15B-A2.5B | `minicpm5-15b-a2.5b-q4` 1.0.0 | Q4 | none | 512K |

Kolibri 1.1 was planned but left out: llama.cpp v1.1.1 cannot load it (upstream PR #32891).

## Verdict

**Qwen 3.8 27B is still the most capable model here, and Qwen4 35B-A3B matches it at less
than half the time.** Qwen4's pass rate is 2.3 points lower (95% CI -7.8 to +2.3, p = 0.56)
and its judge score is the same (+0.02). It finished the whole scorecard in 8.7 hours, against
23.2 for Qwen 3.8 27B. It falls behind on craftbook authoring (fan-out and gate scripts) and on
the look of the core game builds.

**Qwen 3.8 Flash Next writes the best work but finishes less of it, and slowly.** Sonnet scored
it highest on every suite (+0.59 over Qwen 3.8 27B, p < 0.001). It passed 7.8 points fewer
(p = 0.04) and took 43 hours, almost twice any other model.

**Inkling 2 Mini sits between them:** 5.4 points fewer passes (p = 0.09) and a judge score 0.26
lower (p = 0.04). As in November, it is reviewed lower on developer work.

**MiniCPM5 is clearly last** on both measures (-14.7 points, p = 0.001; judge -0.83, p < 0.001).
It is also the fastest model and uses the least memory.

These are four comparisons against one reference, so p-values near 0.04 are weak evidence.
Only MiniCPM5's pass rate and the Flash Next and MiniCPM5 judge differences would survive a
Bonferroni correction (p < 0.0125).

## Results

| | Qwen 3.8 27B | Qwen4 35B-A3B | Inkling 2 Mini | Flash Next | MiniCPM5 |
|---|---|---|---|---|---|
| **Passed (of 129)** | **111 (86.0%)** | **108 (83.7%)** | **104 (80.6%)** | **101 (78.3%)** | **92 (71.3%)** |
| Without the 5 caveat books (of 114) | 111 (97.4%) | 108 (94.7%) | 104 (91.2%) | 101 (88.6%) | 92 (80.7%) |
| core (of 33) | 33 | 33 | 31 | 33 | 27 |
| productivity (of 39) | 32 | 33 | 33 | 27 | 25 |
| developer (of 30) | 21 | 19 | 19 | 20 | 18 |
| complex-work (of 27) | 25 | 23 | 21 | 21 | 22 |
| By round (of 43) | 36, 37, 38 | 35, 35, 38 | 35, 33, 36 | 34, 35, 32 | 31, 30, 31 |
| Sonnet judge mean | 6.58 (57) | 6.60 (57) | 6.35 (56) | **7.18** (57) | 5.77 (56) |
| Median generation speed | 37.1 t/s | 52.1 t/s | 52.5 t/s | 29.3 t/s | 84.4 t/s |
| Median prefill speed | 842 t/s | 1,868 t/s | 608 t/s | 743 t/s | 2,888 t/s |
| Median trial | 3.8 min | 2.3 min | 3.0 min | 9.6 min | 1.8 min |
| Total time | 23.2 h | 8.7 h | 15.4 h | 43.0 h | 11.8 h |

Every model, minus Qwen 3.8 27B, paired by scenario. Each scenario's pass rate over three rounds
is compared, with a 95% bootstrap CI over scenarios and an exact two-sided sign-flip p:

| Model | Pass difference, 43 scenarios | p | Without caveat books (38) | p | Judge difference (19 judged scenarios) | p |
|---|---|---|---|---|---|---|
| Qwen4 35B-A3B | -2.3 pts [-7.8, 2.3] | 0.56 | -2.6 [-8.8, 2.6] | 0.56 | +0.02 [-0.21, 0.24] | 0.89 |
| Inkling 2 Mini | -5.4 [-10.9, -0.8] | 0.09 | -6.1 [-12.3, -0.9] | 0.09 | -0.26 [-0.51, -0.04] | 0.04 |
| Flash Next | -7.8 [-14.7, -1.6] | 0.04 | -8.8 [-16.7, -1.8] | 0.04 | **+0.59 [0.35, 0.84]** | <0.001 |
| MiniCPM5 | **-14.7 [-24.0, -7.0]** | 0.001 | -16.7 [-26.3, -7.9] | 0.001 | **-0.83 [-1.12, -0.56]** | <0.001 |

Three of Flash Next's failures are speed-sensitive (below): two reached a scenario's time
limit, and in one a time-triggered stop cut off a turn still running. Leaving them out, which
favors Flash Next, moves its difference to -5.4 points [-11.6, 0.0]. No other model had a
speed-sensitive failure.

## The five caveat books, and what they hide

Five craftbook scenarios failed in all 75 of their trials (5 models × 3 rounds):
powerpoint-deck, week-plan, codemod-sweep, refactor-module and bug-fix-tdd. Since `1e89cbf9`
(Dec 4) workflow scenarios are graded on the first handoff with no harness repair turns. The
outcome-rendered task never asks for the section headings these books' `test.json` checks,
and week-plan also looks for a `tasks/eval/report.md` that is not written. The owner decided on
2026-12-05 to keep the grading unchanged for this run (`PLAN.md`, "Grading caveat").

This run measures how much that grading costs:

- The deliverables exist. Sonnet judged all five books for every model at 4.5 to 7.5, in the
  same range as scenarios that pass.
- On the other 38 scenarios, Qwen 3.8 27B and Inkling match their November results almost
  exactly (table below). On the five books they went from 14/15 and 13/15 in November to 0/15.
  So the fall in their totals (124 → 111 and 116 → 104) is grading, not capability.
- craftbook-code-review is a sixth scenario the first-handoff grading affects. All 7 of its
  failures fail the same check, "seeded workspace input(s) have not been read yet": the
  assignee handed off without opening the brief, and nothing gave it a second turn. Qwen4 and
  Inkling passed it 1 of 3 times, MiniCPM5 never. Inkling passed it 3 of 3 in November, with
  repair turns.

The totals are still comparable between the five models, because every model loses the same
15 trials on the five books. They are not comparable with any earlier scorecard.

## Judge (Claude Sonnet 5.5)

All 283 judgments came from `claude-sonnet-5-5` through the `anthropic-cli` provider; no other
judge model appears in any trial. The judge rubric covers 19 of the 43 scenarios and scores only
trials that left a deliverable: 57 per model, 56 for Inkling and MiniCPM5 (one trial each left
nothing). The judge never changes a pass or fail.

| Judge mean | Qwen 3.8 27B | Qwen4 35B-A3B | Inkling 2 Mini | Flash Next | MiniCPM5 |
|---|---|---|---|---|---|
| core builds (tictactoe, tankcombat, petshop) | 6.44 | 5.78 | 6.51 | **7.27** | 4.76 |
| productivity (9 scenarios) | 6.89 | 7.03 | 6.73 | **7.22** | 6.07 |
| developer (6) | 6.29 | 6.39 | 5.76 | **7.16** | 5.80 |
| complex-work (invoice-run) | 6.00 | 6.53 | 5.73 | **6.60** | 5.93 |
| Rounds 1, 2, 3 | 6.46, 6.67, 6.61 | 6.64, 6.56, 6.61 | 6.42, 6.38, 6.26 | 7.16, 7.18, 7.18 | 5.50, 6.06, 5.73 |

- **Flash Next** scores highest on every suite, and is the only model at 7 or above on all
  three games (tankcombat 7.0, petshop 7.4, tictactoe 7.4). Compared with Qwen 3.8 27B, developer is +0.86
  (p = 0.03) and core +0.82.
- **Qwen4** writes as well as Qwen 3.8 27B on productivity and developer, but its games look
  weaker (tankcombat 4.1 against 5.4).
- **Inkling** is reviewed 0.60 lower on developer work (p = 0.03). November found the same
  direction (-0.88).
- **MiniCPM5** is lowest on almost everything, and lowest of all on the games (tankcombat 3.1).

Per-axis means are in `results.md`.

## Performance

| | Qwen 3.8 27B | Qwen4 35B-A3B | Inkling 2 Mini | Flash Next | MiniCPM5 |
|---|---|---|---|---|---|
| Speculation (draft acceptance) | DFlash2 (57%) | none | DSpark (76%) | none | none |
| Median generation | 37.1 t/s | 52.1 t/s | 52.5 t/s | 29.3 t/s | 84.4 t/s |
| Median prefill | 842 t/s | 1,868 t/s | 608 t/s | 743 t/s | 2,888 t/s |
| Median trial | 3.8 min | 2.3 min | 3.0 min | 9.6 min | 1.8 min |
| Hours: core / productivity / developer / complex-work | 1.3 / 2.7 / 3.5 / 15.7 | 1.0 / 1.9 / 1.8 / 3.9 | 1.5 / 2.1 / 2.8 / 9.0 | 3.3 / 12.2 / 10.2 / 17.4 | 0.9 / 2.6 / 1.6 / 6.7 |
| Total hours | 23.2 | 8.7 | 15.4 | 43.0 | 11.8 |
| Tokens read / written | 20.3M / 1.65M | 7.1M / 1.15M | 11.7M / 1.27M | 14.1M / 3.58M | 8.6M / 2.19M |
| Peak machine memory, median / max | 49 / 61 GB | 59 / 69 GB | 41 / 52 GB | 77 / 88 GB | 33 / 42 GB |

How these were measured:
- Speeds are each trial's own engine-reported rates (the median over 129 trials), with the
  model's catalog speculation on.
- Memory is the whole machine's peak during a trial, including the daemon and the system
  service, not the engine alone.

What the numbers say:
- **Qwen4** reads a third as much input as Qwen 3.8 27B and runs complex-work in a quarter of
  the time (3.9 h against 15.7 h). Its 1M context did not push memory past 69 GB.
- **Flash Next** is the slowest model to decode. It also writes 1.6 to 3 times as many
  tokens as the others, and its median trial is 2.5 times Qwen 3.8 27B's.
- **MiniCPM5** is the fastest model on every measure and the lightest on memory.
- Bare-engine speeds of the same models on this build are in the native 0.1.66 check
  (`evals/runs/native-0.1.66-2026-12-04/REPORT.md` in the local archive).

## Where the models differ

18 of the 43 scenarios passed in all 15 trials. Outside the caveat books, these separated the
models (passes out of 3 per model, in the order Qwen 3.8 27B, Qwen4, Inkling, Flash Next,
MiniCPM5):

| Scenario | Passes | Of 15 |
|---|---|---|
| complex-work/author-fanout | 2, 1, 1, 2, 0 | 6 |
| complex-work/author-gate-script | 3, 1, 1, 1, 2 | 8 |
| developer/code-review | 3, 1, 1, 3, 0 | 8 |
| complex-work/export-generalize | 2, 3, 2, 0, 3 | 10 |
| productivity/constrained-comms | 2, 3, 3, 3, 0 | 11 |
| core/failing-tests-spec | 3, 3, 3, 3, 0 | 12 |
| productivity/conflict-synthesis | 3, 3, 3, 1, 2 | 12 |
| productivity/wikipedia-research-brief | 3, 3, 3, 2, 1 | 12 |

**Qwen 3.8 27B** had 3 failures outside the caveat books:
- author-fanout (round 1): the recipe produced 2 of 4 per-store runs.
- export-generalize (round 2): a retry loop.
- constrained-comms (round 1): the notice came in at 139 words against a floor of 140.

**Qwen4 35B-A3B** had 6:
- author-fanout, twice: the recipe repeated steps per store instead of declaring a fan-out.
- author-gate-script, twice: one chat stall, one exhausted repair.
- code-review, twice: handed off without reading the brief.

**Inkling 2 Mini** had 10:
- Authoring: author-fanout ×2, author-gate-script ×2, edit-midtask ×1 (stall), export-generalize ×1.
- code-review ×2.
- One each on plan-and-estimate and schema-migration.
- Reasoning cut-offs on single-action turns (the 1,024-character guard) are down to 22 in
  11 trials, from 42 in 23 in November. None of them decided a trial.

**Qwen 3.8 Flash Next** had 13:
- export-generalize, 0 of 3: the recipe's own run, which this scenario grades, never
  finished. Once it never started the run. Twice it started the task and left it active, and
  in round 3 the Q1 output file was also empty.
- author-gate-script ×2, author-fanout ×1.
- conflict-synthesis ×2 (retry loops), docblocks-theme-roundtrip ×1,
  wikipedia-research-brief ×1, deep-security-review ×1 (round 3: a stall-based stop cut
  off a turn 243 seconds old, so it counts as speed-sensitive).
- spreadsheet-model ×2: both reached the scenario's 60-minute limit. Each sat at 5 of 6
  checks for its last 26 and 43 minutes, calling a tool about every 2.5 minutes, while the
  task's own gate kept refusing the result. That is a stall the time limit ended, not work cut
  off mid-progress. Inkling failed the same way in November.

**MiniCPM5** had 22:
- failing-tests-spec, 0 of 3: the tests never went green.
- constrained-comms, 0 of 3: 83 to 100 words against a 140-word floor.
- code-review, 0 of 3; author-fanout, 0 of 3.
- wikipedia-research-brief, 1 of 3: claim calibration.
- Eight single failures elsewhere.
- 5 ramble aborts; every other model had at most 1.

## Against the November round (descriptive)

The November round (published as `2026-11-27-spark-inkling-qwen`) ran Qwen 3.8 27B and
Inkling on llama.cpp v1.1.0, gezel `f6fe5ac2`, with harness repair turns. Over all 43
scenarios, Qwen 3.8 27B is 10.1 points lower here [-20.2, -1.6] and Inkling 9.3 [-20.2, 0.0],
with the judge unchanged (-0.03, -0.09). That gap is the five caveat books: 14 and 13 of 15
in November, 0 of 15 now. On the 38 scenarios outside them:

| | Passed, Dec / Nov | Pass difference | Judge difference | Generation t/s, Dec / Nov | Prefill t/s, Dec / Nov | Median trial, Dec / Nov |
|---|---|---|---|---|---|---|
| Qwen 3.8 27B | 111 / 110 of 114 | +0.9 pts [-1.8, 3.5] | +0.01 | 37.8 / 36.8 | 842 / 839 | 2.8 / 2.9 min |
| Inkling 2 Mini | 104 / 103 of 114 | +0.9 pts [-5.3, 6.1] | -0.05 | 53.0 / 43.9 | 613 / 429 | 2.4 / 3.6 min |

- **Quality:** no change for either model. The one scenario that moved by half or more is
  Inkling's code-review (1/3 against 3/3), explained above.
- **Speed:** Qwen 3.8 27B is unchanged. Inkling decodes 21% faster and prefills 43% faster.
  That is consistent with the bare-engine gains measured for v1.1.1, and it came despite
  Inkling now running its catalog micro-batch of 128 (in November the harness forced 512).
- Engine and framework both changed between the rounds, so neither difference is an
  engine-only effect.

## Run integrity

- **Coverage:** all 645 trials are present, exactly one per model, scenario and round.
- **Speculation:** every trial ran the speculation its catalog entry sets (checked against
  llama-server's own log lines), so none were excluded.
- **Judge:** all 283 judgments came from Claude Sonnet 5.5.
- **Engine:** every launch reports llama.cpp v1.1.1, build 12977, commit `1579b025`. The launch
  log's `nativeRelease: 0.1.65` is the release pin compiled into the Dec 4 build, not the
  binary that ran.
- **Daemon:** the gezel daemon build (`dist`, built Dec 4 20:44–20:46) is the same for every
  cell.
- **Harness:** round 1's core cells for four models ran the harness at `02049428` with the
  lazy-table and model-cache fixes still uncommitted. Every later cell ran at `f96a4c40`, where
  those fixes are committed. The other harness changes between the two only add the memory
  benchmark, which no scorecard scenario uses.
- **Power outage, Dec 8 12:17:** it interrupted MiniCPM5's round-3 complex-work cell during
  author-gate-script.
  - The partial trial is set aside in `interrupted-2026-12-08/` and is not graded.
  - The two remaining scenarios were run on their own, and the cell summary was rebuilt from
    all nine scenario results (`scripts/merge-cell-summary.mjs`, `resume.sh`).
  - Everything after that ran through the unchanged `run.sh`. No finished trial was rerun, so
    none was counted twice.

## Findings and follow-ups

1. **Revisit the grading before the next scorecard.** This is the decision deferred on Dec 5.
   Five books cost every model 15 of 129 trials, and code-review's source-read check fails
   models on the first handoff. The questions are:
   - Should workflow scenarios be graded on the first handoff?
   - Should those books' `test.json` heading checks be aligned with what the outcome-rendered
     task asks for?
   - week-plan's `tasks/eval/report.md` path.
2. **author-fanout, a lead.** Two of its failures (Qwen 3.8 27B and Inkling, both round 1)
   declared the fan-out correctly but produced only 2 of 4 per-store runs. Check whether that
   is the recipe's item list or the runtime's fan-out before treating it as a model failure.
3. **Flash Next export-generalize, 0 of 3.** It never brings the recipe's own run to a
   finish (once never started, twice left active). Worth a prompt or nudge look, since the
   other models pass this scenario 10 times in 12.
4. **Inkling on v1.1.1:** `reasoning_effort: none` still produces reasoning long enough to hit
   the constrained-turn guard (22 cut-offs). This was open from November.
5. **Still open from the native report:**
   - Fix the committed gilde Qwen4 entry (this run used a corrected copy).
   - Qwen4's `kvBytesPerTokenF16` (about 25,600 bytes).
   - A lazy-to-fit choice for Vulkan and ROCm integrated GPUs.
6. **Published** as scorecard round `2026-12-04-spark-native-0-1-66` by
   `scripts/import-spark-native-0166-scorecard.mjs`, with raw verdicts: nothing was rescored,
   and the round note explains the caveat books. If the grading decision later reclassifies
   them, the importer is the place to do it, as a recorded classification correction.

## Files

- `PLAN.md`: models, catalog copy, the lazy-table fix and restart, the grading caveat, the outage.
- `analyze.mjs`: the analysis; `results.md` and `results.json`: its output.
- `run.sh`, `resume.sh`, `scripts/merge-cell-summary.mjs`: the driver and the outage resume.
- `driver-main.log`, `cells-main.log`, `judge-native0166-2026-12-04-r{1,2,3}.log`: logs.
- Trials: `../scorecard-native0166-2026-12-04-r{1,2,3}/<model>/<suite>/<scenario>/<trial>/`.
