# Five-model scorecard on native 0.1.66 (llama.cpp v1.1.1)

2026-12-09. DGX Spark (GB10, 121 GB unified memory). Four scorecard suites (core,
productivity, developer, complex-work: 43 scenarios), three rounds, one trial per scenario
per round, so 129 trials per model and 645 in all. Every model ran at its catalog defaults on
CUDA through gezel's llama.cpp provider. Claude Sonnet 5.5 judged every round. The run took
2026-12-04 20:48 to 2026-12-09 04:08, with one power outage on Dec 8 (see "Run integrity").

The plan, the catalog copy and the grading decision are in `PLAN.md`. Every number below
comes from `analyze.mjs`, which writes `results.md` (all tables, the full scenario matrix
and every failure) and `results.json`. Pass counts are **corrected** for four grader defects
found after the round (see "Grading corrections"), applied to the trials' own files by
`scripts/regrade.mts` (ledger: `regrade.json`) with nothing rerun or re-judged; the raw counts
are given beside them.

| Model | Catalog id | Weights | Speculation | Context |
|---|---|---|---|---|
| Qwen 3.8 27B | `qwen3.8-27b-q4` 1.0.7 | Q4 | DFlash2 drafter | 256K |
| Qwen4 35B-A3B | `qwen4-35b-a3b-q4` 1.0.0 (corrected entry) | Q4 | none (MTP drafter not wired) | 1M |
| Inkling 2 Mini | `inkling2-mini-26b-nvfp4` 1.0.0 | NVFP4 | DSpark drafter | 256K |
| Qwen 3.8 Flash Next | `qwen3.8-flash-next-iq4` 1.1.2 | IQ4_XS, 93.7 GB | none (MTP drafter not wired) | 64K (catalog) |
| MiniCPM5 15B-A2.5B | `minicpm5-15b-a2.5b-q4` 1.0.0 | Q4 | none | 512K |

Kolibri 1.1 was planned but left out: llama.cpp v1.1.1 cannot load it (upstream PR #32891).

Qwen4 and Flash Next both publish an MTP drafter as a separate GGUF (ggml-org's
`mtp-Qwen4-35B-A3B-*.gguf`, unsloth's `MTP/mtp-Qwen3.8-Flash-Next-*.gguf`), and llama.cpp v1.1.1
has an MTP graph for their `qwen4exp` architecture, but neither catalog entry wires one in. Both
ran without speculation, so their speeds here are without a drafter.

## Verdict

**Qwen 3.8 27B is still the most capable model here, and Qwen4 35B-A3B matches it in well under
half the time.** Qwen 3.8 27B passed 127 of 129 and Qwen4 124. Qwen4's pass rate is 2.3 points
lower (95% CI -7.8 to +2.3, p = 0.56) and its judge score is the same (+0.02). It finished the
whole scorecard in 8.7 hours, against 23.2. It falls behind on craftbook authoring (fan-out and
gate scripts) and on the look of the core game builds.

**Qwen 3.8 Flash Next writes the best work but finishes less of it, and slowly.** Sonnet scored
it highest on every suite (+0.59 over Qwen 3.8 27B, p < 0.001). It passed 8.5 points fewer
(116 of 129, p = 0.02) and took 43 hours, almost twice any other model, running without the MTP
drafter its repository publishes.

**Inkling 2 Mini sits between them:** 122 of 129, 3.9 points fewer passes (p = 0.19), and a
judge score 0.26 lower (p = 0.04). As in November, it is reviewed lower on developer work.

**MiniCPM5 is clearly last** on both measures (110 of 129; -13.2 points, p = 0.002; judge
-0.83, p < 0.001). It is also the fastest model and uses the least memory.

These are four comparisons against one reference, so p-values near 0.04 are weak evidence.
Only MiniCPM5's pass rate and the Flash Next and MiniCPM5 judge differences would survive a
Bonferroni correction (p < 0.0125).

## Results

| | Qwen 3.8 27B | Qwen4 35B-A3B | Inkling 2 Mini | Flash Next | MiniCPM5 |
|---|---|---|---|---|---|
| **Passed (of 129), corrected** | **127 (98.4%)** | **124 (96.1%)** | **122 (94.6%)** | **116 (89.9%)** | **110 (85.3%)** |
| As graded live | 111 | 108 | 104 | 101 | 92 |
| core (of 33) | 33 | 33 | 31 | 33 | 27 |
| productivity (of 39) | 38 | 39 | 39 | 33 | 31 |
| developer (of 30) | 30 | 29 | 30 | 28 | 30 |
| complex-work (of 27) | 26 | 23 | 22 | 22 | 22 |
| By round (of 43) | 42, 42, 43 | 41, 40, 43 | 42, 39, 41 | 39, 40, 37 | 37, 36, 37 |
| Sonnet judge mean | 6.58 (57) | 6.60 (57) | 6.35 (56) | **7.18** (57) | 5.77 (56) |
| Median generation speed | 37.1 t/s | 52.1 t/s | 52.5 t/s | 29.3 t/s | 84.4 t/s |
| Median prefill speed | 842 t/s | 1,868 t/s | 608 t/s | 743 t/s | 2,888 t/s |
| Median trial | 3.8 min | 2.3 min | 3.0 min | 9.6 min | 1.8 min |
| Total time | 23.2 h | 8.7 h | 15.4 h | 43.0 h | 11.8 h |

Every model, minus Qwen 3.8 27B, paired by scenario. Each scenario's pass rate over three rounds
is compared, with a 95% bootstrap CI over scenarios and an exact two-sided sign-flip p:

| Model | Pass difference, 43 scenarios | p | As graded live | p | Judge difference (19 judged scenarios) | p |
|---|---|---|---|---|---|---|
| Qwen4 35B-A3B | -2.3 pts [-7.8, 2.3] | 0.56 | -2.3 [-7.8, 2.3] | 0.56 | +0.02 [-0.21, 0.24] | 0.89 |
| Inkling 2 Mini | -3.9 [-8.5, 0.0] | 0.19 | -5.4 [-10.9, -0.8] | 0.09 | -0.26 [-0.51, -0.04] | 0.04 |
| Flash Next | -8.5 [-15.5, -2.3] | 0.02 | -7.8 [-14.7, -1.6] | 0.04 | **+0.59 [0.35, 0.84]** | <0.001 |
| MiniCPM5 | **-13.2 [-21.7, -5.4]** | 0.002 | -14.7 [-24.0, -7.0] | 0.001 | **-0.83 [-1.12, -0.56]** | <0.001 |

Three of Flash Next's failures are speed-sensitive (below): two reached a scenario's time
limit, and in one a time-triggered stop cut off a turn still running. Leaving them out, which
favors Flash Next, moves its difference to -6.2 points [-12.4, -0.8]. No other model had a
speed-sensitive failure.

## Grading corrections

As graded live, five craftbook scenarios failed in all 75 of their trials (powerpoint-deck,
week-plan, codemod-sweep, refactor-module, bug-fix-tdd), and code-review and author-fanout
failed more often than their deliverables justified. An investigation after the round traced
these to four grader defects. Each was fixed in the harness or in Gilde, then applied to this
round's own evidence: every failed trial's saved files were re-judged by the corrected checks,
and a trial was corrected only when nothing was left failing. Nothing was rerun or re-judged.

| Correction | What was wrong | Regraded | Now pass |
|---|---|---|---|
| Outcome tasks judged on their contract | On device, contracted books render as outcome tasks with no recipe shown, yet the grader checked the recipe's headings, `Verdict:` line, `## Slide N` outline, task notes and tool calls. The harness already had contract-scoped grading but used it only for explicit strategy arms. | 61 | 58 |
| week-plan's report read from the artifacts drawer | The test's deliverable lacked `"artifact": true`; every model wrote the report where the book says, and all 15 pass its content checks there. Fixed in week-plan 1.0.6. | 15 | 15 |
| Unread seeded inputs reported, not judged | With no harness repair turns, code-review failed on a brief (which only repeats the request) not being opened. | 7 | 7 |
| author-fanout counts the host that fanned out | The grader counted an earlier non-fan-out run of the book; the project history records all four per-store runs of the later one. | 3 | 3 |

83 verdicts changed, all from fail to pass. The three regraded trials that still fail are
genuine: MiniCPM5's ab-test-readout computed the lift as 0.0125 instead of 1.25 points and
recommended shipping; Qwen4's codemod-sweep (round 2) failed its code oracle; and Flash Next's
refactor-module (round 3) never finished, stalled on a Gezel consultation deadlock (now
fixed). The contract-scoped checks still require the delivered files: the PowerPoint deck in
`deliverables/`, the deck's text, the code oracles and a finished task.

Two failures stand that a fix would likely have changed, because they changed what ran rather
than how it was graded: export-generalize's first check message went to the idle Meester, who
started a second task that competed for the engine (and in Flash Next's round 3 overwrote the
graded output), and the refactor-module deadlock above. Both are fixed for future runs.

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
| Speculation (draft acceptance) | DFlash2 (57%) | none (MTP not wired) | DSpark (76%) | none (MTP not wired) | none |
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

18 of the 43 scenarios passed in all 15 trials as graded live; after the corrections, 23 did.
These separate the models (passes out of 3 per model, in the order Qwen 3.8 27B, Qwen4,
Inkling, Flash Next, MiniCPM5):

| Scenario | Passes | Of 15 |
|---|---|---|
| complex-work/author-gate-script | 3, 1, 1, 1, 2 | 8 |
| complex-work/author-fanout | 3, 1, 2, 3, 0 | 9 |
| complex-work/export-generalize | 2, 3, 2, 0, 3 | 10 |
| productivity/constrained-comms | 2, 3, 3, 3, 0 | 11 |
| core/failing-tests-spec | 3, 3, 3, 3, 0 | 12 |
| productivity/conflict-synthesis | 3, 3, 3, 1, 2 | 12 |
| productivity/wikipedia-research-brief | 3, 3, 3, 2, 1 | 12 |

**Qwen 3.8 27B** had 2 failures: export-generalize (round 2, a retry loop) and
constrained-comms (round 1: 139 words against a floor of 140).

**Qwen4 35B-A3B** had 5:
- author-fanout, twice: it wrote a made-up `"fanout"` field instead of a step's `spawn`;
  `craftbook_write` accepted it and silently dropped it (now refused).
- author-gate-script, twice: one paused on a gate script whose number input arrived as text
  (now converted), one exhausted repair.
- codemod-sweep (round 2): the code oracle failed.

**Inkling 2 Mini** had 7:
- Authoring: author-fanout (round 2, no fan-out), author-gate-script ×2 (one on a gate script
  with a top-level `return`, now caught when the book is written), edit-midtask (it edited the
  recipe instead of the running task), export-generalize ×1.
- One each on plan-and-estimate and schema-migration.
- Reasoning cut-offs on single-action turns (the 1,024-character guard) are down to 22 in
  11 trials, from 42 in 23 in November. None of them decided a trial.

**Qwen 3.8 Flash Next** had 13:
- export-generalize, 0 of 3: the recipe's own run never finished. In rounds 1 and 3 the
  parallel task the Meester started (above) competed with it; round 2 is a genuine failure.
- author-gate-script ×2; conflict-synthesis ×2 (retry loops); docblocks-theme-roundtrip ×1;
  wikipedia-research-brief ×1.
- spreadsheet-model ×2: both reached the scenario's 60-minute limit, each stuck at 5 of 6
  checks for its last 26 and 43 minutes while the task's gate kept refusing the result.
- deep-security-review (round 3): a stall-based harness stop cut off a turn 243 seconds old
  that was still working (the detector is fixed); counted as speed-sensitive.
- refactor-module (round 3): the consultation deadlock.

**MiniCPM5** had 19:
- failing-tests-spec, 0 of 3: the tests never went green.
- constrained-comms, 0 of 3: 83 to 100 words against a 140-word floor.
- author-fanout, 0 of 3; wikipedia-research-brief, 1 of 3 (claim calibration).
- Eight single failures elsewhere.
- 5 ramble aborts; every other model had at most 1.

## Against the November round (descriptive)

The November round (published as `2026-11-27-spark-inkling-qwen`) ran Qwen 3.8 27B and
Inkling on llama.cpp v1.1.0, gezel `f6fe5ac2`, with harness repair turns. With the
corrections, the two rounds agree: over all 43 scenarios Qwen 3.8 27B is +2.3 points
[-0.8, 5.4] and Inkling +4.7 [0.0, 9.3], with the judge unchanged (-0.03, -0.09). On the five
books, 15 of 15 each now, against 14 and 13 of 15 in November. On the 38 scenarios outside them:

| | Passed, Dec / Nov | Pass difference | Judge difference | Generation t/s, Dec / Nov | Prefill t/s, Dec / Nov | Median trial, Dec / Nov |
|---|---|---|---|---|---|---|
| Qwen 3.8 27B | 112 / 110 of 114 | +1.8 pts [-1.8, 5.3] | +0.01 | 37.8 / 36.8 | 842 / 839 | 2.8 / 2.9 min |
| Inkling 2 Mini | 107 / 103 of 114 | +3.5 pts [-0.9, 7.9] | -0.05 | 53.0 / 43.9 | 613 / 429 | 2.4 / 3.6 min |

- **Quality:** no change for either model.
- **Speed:** Qwen 3.8 27B is unchanged. Inkling decodes 21% faster and prefills 43% faster.
  That is consistent with the bare-engine gains measured for v1.1.1, and it came despite
  Inkling now running its catalog micro-batch of 128 (in November the harness forced 512).
- Engine, framework and grading all changed between the rounds, so neither difference is an
  engine-only effect.

## Run integrity

- **Coverage:** all 645 trials are present, exactly one per model, scenario and round.
- **Speculation:** every trial ran the speculation its catalog entry sets (checked against
  llama-server's own log lines), so none were excluded.
- **Judge:** all 283 judgments came from Claude Sonnet 5.5.
- **Corrections:** 83 verdicts changed from fail to pass under corrected graders, judged
  from each trial's saved files; the raw verdicts are kept beside them (`regrade.json`).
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

Fixed after the round (uncommitted in this checkout):

1. **Eval harness** (`evals/src`): outcome-rendered tasks are graded on their contract;
   unread seeded inputs are reported, not judged, with no repair turns; the authoring
   mission text no longer tells ordinary runs not to build; author-fanout counts the host
   that fanned out; export-generalize sends its checks to the worker instead of the
   Meester and defers the retry-loop stop while the graded task works; the stale no-write
   stop waits for a turn that is still calling tools; a pause that was resumed no longer
   books as `task-paused-unrecovered`.
2. **Gezel runtime:**
   - The consultation deadlock: a stale ask's cleanup removed a newer ask's edge, so the
     newer consultation queued behind the asker waiting for it (`chat/manager.ts`).
   - `craftbook_write` refuses unknown fields (Qwen4's `"fanout"`) instead of dropping them.
   - Gate and step scripts accept a number or boolean input that arrives as text, since
     craftbook parameters interpolate as strings.
   - Writing a book refuses a gate script with a top-level `return` or `gateResult({...})`
     called with an object.
3. **Gilde** (`../gilde`, unpublished): week-plan 1.0.6 reads its report from the artifacts
   drawer; code-review 1.0.5 checks that the report catches the four seeded defects with a
   request-changes verdict (1.0.4 had been converted to a processability test with no
   quality check).

Still open:

1. **Drafters for Qwen4 and Flash Next.** Both publish MTP drafters and llama.cpp v1.1.1 has an
   MTP graph for `qwen4exp`; wire them into the Gilde entries after a measured on/off run.
2. **The harness's setup text** still lists a recipe's process files as required deliverables
   for runs that will render as outcomes (it is written before the strategy is known).
3. **A broken gate script** still pauses a task that only the authoring session could fix, and
   nothing tells that session. The Keurmeester's `rewrite_craftbook` does not yet refuse
   unknown fields.
4. **Still open from the native report:** fix the committed Gilde Qwen4 entry (this run used a
   corrected copy); Qwen4's `kvBytesPerTokenF16` (about 25,600 bytes); a lazy-to-fit choice for
   Vulkan and ROCm integrated GPUs.
5. **Published** as scorecard round `2026-12-04-spark-native-0-1-66` by
   `scripts/import-spark-native-0166-scorecard.mjs`, with the corrected verdicts and every raw
   verdict and correction recorded.

## Files

- `PLAN.md`: models, catalog copy, the lazy-table fix and restart, the grading caveat, the outage.
- `analyze.mjs`: the analysis; `results.md` and `results.json`: its output.
- `scripts/regrade.mts`: the corrected re-grade; `regrade.json`: its ledger.
- `run.sh`, `resume.sh`, `scripts/merge-cell-summary.mjs`: the driver and the outage resume.
- `driver-main.log`, `cells-main.log`, `judge-native0166-2026-12-04-r{1,2,3}.log`: logs.
- Trials: `../scorecard-native0166-2026-12-04-r{1,2,3}/<model>/<suite>/<scenario>/<trial>/`.
